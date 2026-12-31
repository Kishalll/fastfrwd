# What this is 
**FastFrwd** is a platform in which u can upload an entire playlist(with over 100 vids) along with some docs or pdfs and the ai teaches u like how the playlist does.

This is completely **free to use** with no limits (obv until nvidia decides to add some) and all ur data is store locally as chunks so that the responses are **Blazing Fast**.

This saves time and u dont have to watch a full playlist to understand a few concepts. 
or u can just learn the entire playlist thru here.


# Setting up 
1 . Go to https://build.nvidia.com/ and login.

2 . Navigate to the "Explore" tab and create a API key 

3 . Clone this repo and 

```
cd fastfrwd
npm install
npm start
```    
4 . Open http://localhost:3001, enter that API key in Settings, start a new session and u r good to go.

Search runs on ur own computer. The first video or file u add downloads the search models once (about 60 MB).

U can also use ur own key from Google Gemini, OpenRouter, Groq, OpenAI, Anthropic, DeepSeek, xAI, Mistral, Together AI, Fireworks, or any other AI that works like OpenAI (Ollama and LM Studio too). Add it in Settings and pick that AI in the "Answer with" menu. Keys stay in `.env` on ur computer. The paid ones bill u for every question.

If u have [OpenCode](https://opencode.ai), [Codex](https://developers.openai.com/codex), [Claude Code](https://code.claude.com) or the [Antigravity CLI](https://antigravity.google) installed and logged in, u can pick them in the "Answer with" menu instead of NVIDIA. OpenCode only shows its free models, Codex uses ur ChatGPT plan, Claude Code ur Claude plan and Antigravity ur Google account, and each counts towards that plan's limits. Ur question and the matching parts of ur videos and files are sent to the model u pick. Some free models use that data to improve themselves.

A session is one subject, with its own videos, files and chats. U can add a whole YouTube playlist or single videos. Every chat in it answers from those sources only. A playlist only loads while its session is open. Open another session and it pauses until u come back.

Ur sessions and chats are saved on ur own computer in `server/data`. Open, continue or delete a chat under Chats. The YouTube links u added are listed under Video history in Settings, to use them again.

Type / in a chat for commands: /summarize gives the main ideas, /quiz asks u questions, /diagram draws how something works and /find lists every minute where something is said (no AI needed). A topic can follow, like /quiz 10 sorting.

Each chat has a mode: Normal, Code, Maths or Theory. It only changes how answers are written.

**NOTE** - This is still under development . Feel free to Report bugs or Suggest a feature by Starting a [new discussion](https://github.com/Kishalll/fastfrwd/discussions)!

### Sharing with a friend
`npm run share` starts FastFrwd with a new password and shows the [cloudflared](https://github.com/cloudflare/cloudflared) command that makes the link. Anyone with both can use and delete ur sessions and chats, and their questions count towards ur plans. They can't change ur API keys, or use the ones that cost money. Stop it with Ctrl+C and the password is gone. Through the link an answer shows up when it is finished, not word by word.

### Dev Notes:
`npm run dev` starts the server and a page on http://localhost:5173 that shows changes in the code right away. `npm start` packs the page once and only runs the server.

#### TO DO -

- [x] shows no captions found in all vids
- [x] nvidia api fetch error
- [x] file upload rate limited while sending to nvidia api
- [x] make app identify 3 types of pdf(searchable,scaned,empty)
- [x] the sources i hv deleted r showing up as sources
- [x] if i upload a same vid or playlist twices it shd not index the same  vid twice

- [x] when i clear sources chat gets cleared too
- [x] ai not mentioning the files uploaded as sources
- [x] api key dialoug box comes briefly on startup- chk api key in the bg
- [x] file remove from knowledge base
- [ ] improve ai's explaination 
- [x] make all alerts and conformations sent by app not browsers
- [ ] when i ask about a vid , it says bout it but ig it includes unnessary vids as source
- [ ] does not display all sources propery in chat
- [x] add cancel button in playlist processing
- [x] button to retry vids that were not processed
- [x] conformation msg before clearing
- [x] check api valdity b4 starting
- [x] improve settings menu w back button , custom instructions , 
- [x] better key handling
- [ ] add playlist history and store reccent playlist links w heading
- [ ] copy ai's responce link it w the extractor extension

## kill old process - windows command

```
taskkill /F /IM node.exe
```
