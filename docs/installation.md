# Installation

Arcane Arena is a static Owlbear Rodeo extension. Host the repository once and
everyone in the room adds the same manifest URL.

## Publish with GitHub Pages

1. Push this repository to GitHub.
2. Open **Settings → Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**.
4. Choose the `main` branch and `/(root)`, then save.
5. After Pages finishes deploying, the manifest URL is:

   `https://<your-github-username>.github.io/M-brace/manifest.json`

If the repository has a different name or uses a custom domain, update the
asset paths in `manifest.json` to match its published base path.

## Add it to Owlbear Rodeo

1. Open your room in Owlbear Rodeo.
2. Choose **Profile → Add Extension**.
3. Paste the manifest URL and add the extension.
4. Each player and the GM should add the same URL. The GM's client must remain
   in the room to apply edits sent by player clients.

## First use

1. Right-click a token → **Add Statblock**. Set its name, HP, AC and attacks, then save.
2. Select the tokens in the encounter and open Arcane Arena → **Turns** →
   **Add selected**. Right-click → **Add to Initiative** also works.
3. The GM presses **Start**, then advances turns with **Next**.
4. Select an attacker in the scene, click an attack in **Combat**, then select
   the target. Targets with sheets use their AC and receive the HP change. For
   targets without sheets, enter AC and track HP manually.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Owlbear cannot find the manifest | Verify Pages is enabled and that the URL ends in `/M-brace/manifest.json` (or your repo's published path). |
| Player edits do not appear | Make sure the GM is in the room and has the extension loaded. Player changes are sent to the GM client for application. |
| Right-click actions are missing | Actions are registered by the extension's background page. Reload the room after installing or updating. |
| A roll says the target has no sheet | Add a statblock to that token, or enter AC and apply HP manually. |
| An action does not roll | Check the action line in the statblock: `Name | attack | +5 | 1d8+3`. Use `auto` for attacks that do not need a d20 roll. |
