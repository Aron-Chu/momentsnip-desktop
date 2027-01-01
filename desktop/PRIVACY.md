# What Momentsnip Desktop does with your things

Momentsnip Desktop and Tiltup work on your computer. There is no account, and the apps don't report how you use them, count visits or look for updates of themselves.

## When it goes online

It contacts another computer only for these, and that computer sees your IP address, as any website does.

| When | Where | What it gets |
| --- | --- | --- |
| You choose **Set up** | github.com, and nodejs.org for links | The request for the tool |
| You check for a newer yt-dlp | github.com | The request for the file |
| You paste or save a link | The site the video is on and its media servers | The video you asked for. Never your browser's sign-in |
| You agree to captions from speech | huggingface.co | The request for the speech model. Never your video or its sound |
| You open a website from the app | That site, in your own browser | An ordinary visit |

A link sent from Chrome contacts nothing until you save. The windows are drawn by Microsoft Edge WebView2, a part of Windows. Microsoft's own privacy statement covers what that part sends to Microsoft.

**From your phone.** While the **From phone** card is open, this computer accepts files over your home network from the one phone that opened the code. They aren't encrypted on the way, so use a network you trust. The phone can't see what is on this computer.

**An AI on your own computer.** If Ollama is already running here, Tiltup checks for it when you open its box for typed changes. Your typed words go to it only if you choose it. That stays on this computer.

## What it keeps, and for how long

| What | Where | Until |
| --- | --- | --- |
| Your saves | The folder you choose, or Downloads | You delete them |
| Files from your phone | `Downloads\Momentsnip` | You delete them |
| The library: where files are, names, lengths, folders, stars and which site a clip came from | `%LOCALAPPDATA%\com.momentsnip.trim` | You remove the clip, or that folder |
| A note of up to 1,000 files you took off the list, so Chrome doesn't add them again. It holds size, time and file number, not names | The same folder | You delete that folder |
| Tiltup's edits, with any captions and pictures you added | The same folder | 30 days after your last change, or longer if you choose that in Tiltup's settings |
| The speech model, if you asked for it | The same folder | You remove it in Tiltup |
| FFmpeg, yt-dlp and Node.js, if Momentsnip fetched them | `%LOCALAPPDATA%\Momentsnip\Tools` | You remove them |
| Working copies | `%LOCALAPPDATA%\Momentsnip\Temp`, and beside the file being saved | The job ends, or the next start after a crash |

Windows protects the library list, so another Windows account can't read it. Your videos and Tiltup's edits aren't encrypted by the app. The library keeps no web address. A file's own name can include the video's title, because that is the name Momentsnip suggests.

**Removing the app.** The uninstaller asks whether to delete the tools, and whether to delete the library and edits. Unless you say so, both stay. Your saved videos always stay.
