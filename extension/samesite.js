// Logins saved for another page of this site ("same_site_logins"), in the toolbar popup only.
//
// Loaded by the popup, never by a page. The page's own list and its suggestions hold only logins
// saved for that page: its address, the address with or without "www.", or one of the login's
// linked websites. A login saved for another address of the same site (accounts.example.com while
// the page is www.example.com) may be the right account, but any subdomain can be run by someone
// else, so the popup lists these only after a click, each with the address it is saved for, as
// Nuvori for Android does. Everything here is pure; popup.js asks the app and draws the rows.
// eslint-disable-next-line no-unused-vars
var NuvoriSameSite = (() => {
  /** Rows shown at most. */
  const MAX_ROWS = 20;

  /** The address a login is saved for, as the app sends it: a host name with an optional port, else "". */
  function siteLabel(value) {
    if (typeof value !== "string" || value.length > 260) return "";
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/i.test(value) ? value.toLowerCase() : "";
  }

  /**
   * The app's answer to `query_credentials` with `sameSite` as popup rows, or null when it is not a
   * listing. Only labelled, usable choices are kept; each row is marked `sameSite` so the popup
   * fills it with a token from this list and offers no password copy.
   */
  function listing(response) {
    if (response?.status !== "ok" || !Array.isArray(response.credentials)) return null;
    return response.credentials
      .filter((choice) => choice && choice.related === true && typeof choice.id === "string" && choice.id && choice.id.length <= 256
        && typeof choice.selectionToken === "string" && choice.selectionToken && siteLabel(choice.site))
      .slice(0, MAX_ROWS)
      .map((choice) => ({
        id: choice.id,
        title: typeof choice.title === "string" ? choice.title : "",
        username: typeof choice.username === "string" ? choice.username : "",
        site: siteLabel(choice.site),
        passkey: choice.passkey === true,
        mostUsed: choice.mostUsed === true,
        favorite: choice.favorite === true,
        selectionToken: choice.selectionToken,
        sameSite: true,
      }));
  }

  /** The line under the list, or the reason there is none. */
  function statusText(rows, response) {
    if (rows === null) {
      return response?.status === "locked" ? "Unlock Nuvori on Windows to see these logins."
        : response?.status === "desktop_unavailable" ? "Open Nuvori on Windows to see these logins."
        : "Could not list logins from other pages of this site.";
    }
    return rows.length ? "Each is saved for the address shown. Fill one only if it's the account for this page."
      : "No logins are saved for other pages of this site.";
  }

  return { MAX_ROWS, siteLabel, listing, statusText };
})();
