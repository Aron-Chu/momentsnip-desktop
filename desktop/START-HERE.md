# Start here

**Momentsnip Desktop** saves the part of a video you want, on your own computer. **Tiltup**, the editor that comes with it, turns that part into a finished post.

This is an unsigned preview for Windows 11 x64. Windows may say it doesn't know the publisher. Only run a copy you got from someone you trust, and leave Windows security on. If Windows blocks it, stop and leave the protection in place.

## 1. Open it

**If you have the installer,** run it. It installs for your Windows account only, asks for no administrator rights, and puts **Momentsnip** and **Tiltup** in the Start menu.

**If you have the ZIP,** extract the whole folder somewhere you will keep it, then open `momentsnip-desktop.exe`. Keep the files together. To put Tiltup in the Start menu, run `pwsh -NoProfile -File .\tiltup-shortcut.ps1` in that folder once.

Momentsnip needs FFmpeg to open and save video. If the start screen says something is missing, choose **Set up**. It gets FFmpeg, 109 MB, from its own page and checks the file before using it. Links need two more tools, and Momentsnip asks before getting those.

## 2. Save your first clip

1. Choose **Open video** (`Ctrl+O`) and pick a video on this computer. MP4, MOV, MKV, AVI and iPhone videos all work.
2. Drag the two yellow times to the part you want, or click one to type it. **Play clip** plays just that part. A slip is no problem: `Ctrl+Z` takes it back.
3. Choose **Save clip**, then a name and a folder. Your original is never changed.
4. When it's saved, choose **Copy file** and paste it with `Ctrl+V` into a chat or a folder, or choose **Show in folder** and play it. If you used **Fast copy**, check that it doesn't include footage from before your start.
5. Want another part? Move the times and choose **Save next part**. It goes beside the last one with the next number, without asking again. **Save as…** lets you choose the name and folder.

Want something else? Open the save options beside **Save** and pick **GIF**, **Sound** or **Picture**. **Copy the file after saving** is there too: turn it on and every save is ready to paste.

**Finding a clip later.** The library keeps clips under the day you added them, and lists them by kind and by site. Type what you remember in the search box, such as *twitch videos today*.

**From a link.** Paste the address of one public video on the start screen, then choose the whole video, a part of it, or only the sound. Only save videos you have permission to download. Live streams, protected videos and videos that need a sign-in can't be saved. If a link that used to work stops working, open **Help** and choose **Check for a newer version**.

**From your phone.** Open the library, choose **From phone** and scan the code with the phone's camera. Choose your screenshots or videos on the page that opens. They arrive in the library, selected, so `Ctrl+C` copies them. Phone and computer need the same Wi-Fi. If Windows asks whether Momentsnip can use private networks, allow it.

## 3. Finish it in Tiltup

1. After saving, choose **Edit in Tiltup**. You can also open Tiltup from the start screen and choose a video there, or choose **Try the example**.
2. Tiltup shows a few ready versions of your clip. Choose **Use this** on the one you like.
3. Change anything you want. Turn the fixes on or off, type what to change in **Say what else to change**, or open the full editor. `Ctrl+Z` undoes a change.
4. Choose **Save the … video** (the button names its length). It goes into your downloads folder and your Momentsnip library, and Tiltup tells you its name. From there you can choose **Show in folder**, **Open** or **Copy**.

**Captions from speech.** Tiltup can write them for videos in English. The first time, it asks before it gets a 79 MB speech model from huggingface.co. Your video stays on this computer. You can also type captions or use a subtitle file.

**Several clips at once.** Drop more than one video on Tiltup, or a whole folder. They all go to **Clips**, where one change can apply to every clip you've chosen, and one button saves them all.

**Coming back later.** Your edits stay in Tiltup under **Clips**. Opening one that came from Momentsnip brings its clip back too, as long as the file is where it was. If the file moved, or you put the video into Tiltup yourself, Tiltup asks you to choose it again. Your edit is safe either way.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| Something is missing on the start screen | Choose **Set up**, or **Help** for how to add the tools yourself. |
| A link won't load, or it's the wrong video | Check that the address opens the video in a private browser window. If it does, open **Help** and choose **Check for a newer version**. Otherwise save the video another way and open the file. |
| "Finish your current edit" | Momentsnip never replaces an edit you're working on. Close Tiltup when you're done, and the new clip opens. |
| The phone can't open the page | Check that both are on the same Wi-Fi, not a guest network. If you once told Windows no, search the Start menu for **Allow an app through Windows Firewall** and tick Momentsnip. |
| A clip in the library is marked missing | Its file was moved, renamed or deleted. Choose **Find…** and point to where it is now, or put it back. |
| It closed while saving | Nothing half-finished is kept as if it were done. Open it again and save once more. |

## Removing it

**Installed copy.** Open Windows **Settings → Apps → Installed apps** and uninstall Momentsnip. The uninstaller asks whether to remove the video tools it downloaded, and your library list and Tiltup edits. The clips and videos you saved always stay where they are.

**ZIP copy.** If you added the Tiltup shortcut, run `pwsh -NoProfile -File .\tiltup-shortcut.ps1 -Remove` first. Close Momentsnip and delete the folder. The tools are in `%LOCALAPPDATA%\Momentsnip`. Your library list and Tiltup edits are in `%LOCALAPPDATA%\com.momentsnip.trim`. Delete those two folders only if you no longer want them.

More detail about formats, limits and privacy is in [README.md](README.md). Connecting an assistant on this computer is optional and explained in [LOCAL-MCP.md](LOCAL-MCP.md).
