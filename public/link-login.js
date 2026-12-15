// Fragments never reach the server. Keep them client-side through the form
// submission and its 303 redirect (also on language changes and retries).
if (location.hash) {
  const form = document.querySelector("form");
  form.action += location.hash;
  document.querySelector("a[hreflang]").hash = location.hash;
}
