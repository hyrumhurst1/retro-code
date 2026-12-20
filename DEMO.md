# RETRO CODE by Hyrum Hurst

## Before filming

Run `npm start -- --demo` after installing dependencies. Or turn on **Demo mode** under **Settings → Appearance**. The app opens the sample workspace, masks keys and home paths, hides other recent folders and enables quiet clicks. Choose **Resize** for 1440 × 900. Use **Large** text for a phone crop. Keep provider pages, sign-in codes and the clipboard out of the recording.

Warm up a local model before filming. For the online take, connect your own key off camera. Never film authentication. Each presenter should use their own account or local model. The timings below are edit points. Actual inference time varies.

## Shot list

| Time | Shot |
| --- | --- |
| 0–8 s | Start on the live setup card. Show detected Ollama models or choose OpenRouter and use an already configured key. |
| 8–15 s | Open the sample folder, keep **Ask me first**, then start chat. |
| 15–30 s | Type “Make this a website about my dog Biscuit. Use index.html and styles.css.” Show the file edits arriving. |
| 30–40 s | Inspect the diff. Approve **Open preview** and show the dog page. Skip unrelated shell commands. |
| 40–53 s | Ask “Is there a better free model right now?” Use **/free** to run both Finder tools and show today's cards. |
| 53–60 s | Show the privacy and limits rows. Finish on the model picker or the RETRO CODE wordmark. |

## Reset

Keep or undo any outstanding edits. Open **Settings → Appearance → Reset** in demo mode. The app archives the previous sample under `~/Archive/2-maybe`, logs the move in `moves.log`, copies a fresh dog page and returns to setup. The shipped original stays intact.

Run `node scripts/capture.js` to capture the Electron screens in both modes. It uses a separate profile and live Finder data. The sample conversation and approval are repeatable review fixtures. Run `node scripts/ui-smoke.js` for a real Ollama edit and undo.
