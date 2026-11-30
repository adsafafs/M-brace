# Installation

Arcane Arena is a self-hosted Owlbear Rodeo extension. Host it once (free with
GitHub Pages), then everyone in the room installs it from your link.

## 1. Publish the site (GitHub Pages)

1. Make sure this repository is in your GitHub account.
2. Open the repository on GitHub: **Settings → Pages**.
3. Under "Build and deployment" choose **Deploy from a branch**.
4. Branch: `main`, folder: `/ (root)`, then **Save**.
5. Wait 1-2 minutes. The site is live at:

   `https://<your-github-username>.github.io/arcane-arena/`

## 2. Install into Owlbear Rodeo

1. Open your room in Owlbear Rodeo (https://www.owlbear.rodeo).
2. Click your **profile icon (top right) → Add Extension**.
3. Paste the install link:

   `https://<your-github-username>.github.io/arcane-arena/manifest.json`

4. Press **Add**. The "Arcane Arena" button appears at the top left of the room.

Every player in the room adds the same link. The GM does it too — the GM's
client also acts as the fallback for applying damage when a player lacks edit
permission.

## 3. First run (60 seconds)

1. Drop a token on the map, right-click it → **Add Statblock**. Fill in HP and
   AC, pick a monster template (Data tab), or paste a character JSON there —
   see `docs/character-format.md` or use the AI prompt.
2. Select the tokens that will fight, right-click → **Add to Initiative**.
3. Open Arcane Arena → **Turns** tab → **Start combat**. The camera slides to
   whoever is up; press **Next turn** to advance.
4. **Combat** tab → click an attack → click a target token on the map. The roll
   resolves against the target's sheet, HP bars update and the result lands in
   the Combat Log.

## Updating

Push changes to `main` — GitHub Pages redeploys automatically. Players can
press the refresh icon on the extension or reload the room to pick up the new
version.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "Manifest not found" when adding | Check GitHub Pages is enabled and the URL ends with `/manifest.json` |
| Damage not applied to a monster | The attacking player lacks edit permission — the GM's client applies it as a fallback; make sure the GM is online, or grant players update permission in the room settings |
| HP bars missing | Press Setup → "Resync HP bars"; check "Show HP bar" on the sheet and that playersSeeHpBar is enabled for that token |
| Context menu items missing | They only appear on tokens on the Character or Mount layers; reload the room if the extension was just added |
| Camera doesn't follow turns | Setup → "Camera follows the active turn"; the camera never moves to tokens hidden from you |
| Next turn does nothing for a player | Turn advancement runs on the GM's client — make sure the GM is in the room. Players can only press Next on their own token's turn |
