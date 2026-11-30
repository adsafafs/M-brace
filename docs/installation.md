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

1. Drop a token on the map and select it.
2. Open Arcane Arena → **Sheet** tab → paste a character JSON (see
   `docs/character-format.md` or use the AI prompt) → **Import**.
3. Go to the **Combat** tab → click an attack → click a target token on the map.
4. Enjoy the show: damage numbers, impact effects, screen shake and sounds.

## Updating

Push changes to `main` — GitHub Pages redeploys automatically. Players can
press the refresh icon on the extension or reload the room to pick up the new
version.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "Manifest not found" when adding | Check GitHub Pages is enabled and the URL ends with `/manifest.json` |
| No sounds | Sounds start after your first click in the room (browser autoplay rules); check Setup tab → Sound effects |
| Damage not applied to a monster | The attacking player lacks edit permission — the GM's client applies it as a fallback; make sure the GM is online, or grant players update permission in the room settings |
| HP bars missing | Press Setup → "Resync HP bars"; check "Show HP bar" on the sheet and that playersSeeHpBar is enabled for that token |
| Effects look wrong after zooming | Effects size themselves to the token; zoom-dependent scaling is clamped by design |
