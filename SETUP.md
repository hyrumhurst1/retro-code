# Five minutes to your first edit

RETRO CODE by Hyrum Hurst

1. **Download and open.** Extract the source ZIP. Install [Node.js 24](https://nodejs.org/) if needed. Open the project folder in a terminal and run `npm install`, then `npm start`.
2. **Pick a model.** Choose **OpenRouter** and click **Get a free key**. Create your own key on the provider's site. Paste it into the password field in RETRO CODE, pick a zero-price model with tools, then click **Use model**. Never put a key in chat. Settings lets you replace it later. Only the last four characters are shown.
3. **Choose a folder.** Pick a new folder for your website or open the sample. Leave **Ask me first** selected. Click **Continue**, choose your look, then **Start chat**.
4. **Ask for a dog website.** Try “Make me a simple website about my dog Biscuit. Put the page in index.html and the styles in styles.css.” Read any command before approving it. Edits are written as they happen. Use the file tabs to inspect each diff. **Keep** accepts the file and **Undo** restores its earlier contents. **Preview page** opens a static preview.
5. **Find more models.** Open **Find free**, press Ctrl K and choose **Find free models now**, or send `/free`. Select a card for details or connect directly from the table. A tool tag describes provider evidence. A harness-verified tag means the model succeeded at a real file tool call on this installation.

## No account with Ollama

Install [Ollama](https://ollama.com/download) and run a local model with tool support. For example, if your machine has room, run `ollama pull qwen3-vl:8b-instruct` in a terminal. The download may take longer than five minutes. With Ollama running, reopen RETRO CODE or retry the check. Select **Ollama** and choose a model. Continue from step 3.

Local inference keeps chat on the PC. Finder still requests public catalogs and feeds. If a service is unavailable, open **All checks** to retry. Feed cooldowns still apply.

## Staying on free AI

From chat, click **Hardware** or send `/hardware` to check your PC. **Local setup** (`/setup`) walks through goal, disk space, speed and model choices. Review the official source, size and command. Only **Install** starts a download. **Skip** leaves the current model alone. If a runtime or driver is missing, follow the official page and click **Done** for a recheck.

Click **Keep free** or send `/keep` to see alternatives. The list also appears after a usage limit. Installed models come first. Selecting an online option will share recent conversation text with that provider on your next message. A new provider may need a key. Enter it only in the connection form.

You can also ask in plain language. Once a card opens, click its buttons even if the assistant gives no written reply. Typing an answer cannot approve a download or switch models. Send `/setup` or `/keep` again to return to an unfinished card in this chat.

## Controls

- Ctrl O opens the folder screen. Ctrl M opens the model picker. Ctrl comma opens Settings.
- **Always allow in this folder** remembers permission for that specific folder. Commands that could reach outside it still prompt. Remove that permission under **Settings → Safety**.
- **Read only** disables edits and shell commands. Attach a small text file with **@ file**.
- Online usage is subject to provider rules. The optional ChatGPT plan is last under **More sources**. Selecting it is a manual choice.
