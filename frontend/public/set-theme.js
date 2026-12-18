try {
  const raw = localStorage.getItem("homebox/preferences/location");
  const parsed = raw ? JSON.parse(raw) : null;
  const theme = parsed && typeof parsed === "object" ? parsed.theme : null;
  if (theme) {
    document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.classList.add("theme-" + theme);
  }
} catch (e) {
  console.error("Failed to set theme", e);
}
