import { Page } from "@playwright/test";

/**
 * Pre-selects a draft and seat the way the settings panel would have left
 * them. Only applies on a fresh profile, so a reload or an in-test switch
 * keeps whatever the page itself stored.
 */
export async function rememberSelection(
  page: Page,
  opts: { draftId: string; seat: number },
) {
  await page.addInitScript(({ draftId, seat }) => {
    if (localStorage.getItem("activeDraft")) return;
    localStorage.setItem("activeDraft", draftId);
    const selectedSeats = JSON.parse(localStorage.getItem("selectedSeats") ?? "{}");
    localStorage.setItem("selectedSeats", JSON.stringify({ ...selectedSeats, [draftId]: seat }));
  }, opts);
}
