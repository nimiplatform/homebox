package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"net/http"
	"sync"

	"github.com/google/uuid"
	"github.com/hay-kot/httpkit/errchain"
	"github.com/hay-kot/httpkit/server"
	"github.com/rs/zerolog/log"
	v1 "github.com/sysadminsmedia/homebox/backend/app/api/handlers/v1"
	"github.com/sysadminsmedia/homebox/backend/internal/core/services"
	"github.com/sysadminsmedia/homebox/backend/internal/data/ent"
	"github.com/sysadminsmedia/homebox/backend/internal/data/repo"
	"github.com/sysadminsmedia/homebox/backend/internal/sys/validate"
)

const (
	nimiHostKeyHeader     = "X-Nimi-Host-Key"
	nimiLocalEmail        = "household@local.homebox"
	nimiLocalDisplayName  = "Home"
	nimiLocalHousehold    = "My Home"
	nimiLocalCurrencyCode = "USD"
)

var nimiLocalProvisionMu sync.Mutex

// nimiHostKeyMiddleware enforces that every HTTP request to the embedded Nimi companion
// carries the per-launch 256-bit host key injected by the Electron main process.
func nimiHostKeyMiddleware(expectedKey string) func(http.Handler) http.Handler {
	expectedBytes := []byte(expectedKey)

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			provided := r.Header.Get(nimiHostKeyHeader)
			if len(provided) == 0 || subtle.ConstantTimeCompare([]byte(provided), expectedBytes) != 1 {
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.WriteHeader(http.StatusForbidden)
				_, _ = w.Write([]byte(`{"error":"Forbidden"}`))
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// handleNimiLocalSession idempotently provisions a single-household local account
// (complete with starter locations, default tags, and default entity types) inside the
// Nimi-assigned SQLite profile and issues a standard Homebox Bearer + Attachment token pair.
func (a *app) handleNimiLocalSession() errchain.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		nimiLocalProvisionMu.Lock()
		defer nimiLocalProvisionMu.Unlock()

		ctx := r.Context()

		var userID uuid.UUID
		usr, err := a.repos.Users.GetOneEmail(ctx, nimiLocalEmail)
		if err != nil {
			if !ent.IsNotFound(err) {
				log.Error().Err(err).Msg("[nimi.local-session] failed to look up local household user")
				return validate.NewRequestError(err, http.StatusInternalServerError)
			}

			passwordBytes := make([]byte, 24)
			if _, randErr := rand.Read(passwordBytes); randErr != nil {
				return validate.NewRequestError(randErr, http.StatusInternalServerError)
			}

			created, regErr := a.services.User.RegisterUser(ctx, services.UserRegistration{
				Email:    nimiLocalEmail,
				Name:     nimiLocalDisplayName,
				Password: hex.EncodeToString(passwordBytes),
			})
			if regErr != nil {
				log.Error().Err(regErr).Msg("[nimi.local-session] failed to provision local household user")
				return validate.NewRequestError(regErr, http.StatusInternalServerError)
			}

			if _, updErr := a.repos.Groups.GroupUpdate(ctx, created.DefaultGroupID, repo.GroupUpdate{
				Name:     nimiLocalHousehold,
				Currency: nimiLocalCurrencyCode,
			}); updErr != nil {
				log.Warn().Err(updErr).Msg("[nimi.local-session] failed to rename default household group")
			}

			userID = created.ID
		} else {
			userID = usr.ID
		}

		tok, err := a.services.User.IssueLocalSession(ctx, userID)
		if err != nil {
			log.Error().Err(err).Msg("[nimi.local-session] failed to issue local session token")
			return validate.NewRequestError(err, http.StatusInternalServerError)
		}

		return server.JSON(w, http.StatusOK, v1.TokenResponse{
			Token:           "Bearer " + tok.Raw,
			ExpiresAt:       tok.ExpiresAt,
			AttachmentToken: tok.AttachmentToken,
		})
	}
}
