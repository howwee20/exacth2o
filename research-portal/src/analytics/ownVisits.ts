// Shared with the public tracker (site-metrics.js); see the note there on the v2 key.
const exclusionKey = "exacth2o.analytics.excluded.v2";

/** Only the signed-in, top-level portal may exclude a browser by default, never an embedded copy. */
function isAdminPortalWindow() {
  try {
    return window.self === window.top && /^\/portal(?:\.html)?(?:\/|$)/.test(window.location.pathname);
  } catch {
    return false;
  }
}

/** Admins are left out of the counts unless this browser says otherwise. */
export function leaveOutOwnVisits() {
  try {
    if (isAdminPortalWindow() && localStorage.getItem(exclusionKey) === null) localStorage.setItem(exclusionKey, "1");
  } catch { /* Without storage the tracker cannot remember a choice either. */ }
}

export function ownVisitsLeftOut() {
  try { return localStorage.getItem(exclusionKey) !== "0"; } catch { return true; }
}

/** Returns whether the choice was kept. */
export function setOwnVisitsLeftOut(leftOut: boolean) {
  try { localStorage.setItem(exclusionKey, leftOut ? "1" : "0"); return true; } catch { return false; }
}
