# Momentsnip Desktop for Windows

Momentsnip Desktop saves part of a video on your own computer. It works with files you have and with links to public videos. The editor that comes with it, Tiltup, runs on this computer too. This is an unsigned public preview. It uses no account, no browser cookies and no sign-ins.

New here? Read [START-HERE.md](START-HERE.md) first. This page has the detail.

## Open Tiltup directly

The installer adds Tiltup to the Start menu. From the ZIP, run `./momentsnip-desktop.exe --tiltup` to open the editor without the trimmer, or run `pwsh -NoProfile -File .\tiltup-shortcut.ps1` once to add it to the Start menu yourself. Use `-Remove` before you move the folder. The flag takes no file or link. If Tiltup is already open, this brings it back without changing the edit in it. Both windows belong to one app and close independently.

## One trimmer window

Opening this copy of Momentsnip again brings its existing trimmer forward in the same Windows session. A new selection can open from Start or after a completed link save. If an edit, dialog, or another selection is open, finish it or go back to Start before sending again. An incoming selection cannot overwrite your current cut. Tiltup opens in its own editor window.

## Connect Desktop to Chrome

The Momentsnip extension from the Chrome Web Store can't connect to Desktop yet. This part is for people testing the private Chrome preview with ID `gdheemiodmabimgedlhealelcdlhdhih`.

With the installer, tick **Connect the private Chrome preview**. Uninstalling removes the connection. The portable ZIP does not register a browser connection. Then open the preview's options in Chrome and choose **Check Desktop**. If the check fails, compare the versions and make sure the folder hasn't moved.

In Chrome, choose a part of 1 to 60 seconds and press **Open in Desktop**. Chrome sends only the video's public address and the two times. Nothing downloads until you check them in Desktop and save. A live stream, an ad or another player in a feed may not match the address, so compare the title and the times first. Desktop can also open a clip you already saved in Chrome, with **Open a clip saved in Chrome**.

## Download from a link

Paste an HTTPS link to one public video. On the start screen or the link screen, press **Ctrl+V** anywhere, choose **Paste**, or drag the link in from your browser. A link with other words around it is found too. Momentsnip reads the clipboard only when you do one of these. The link goes to its own site straight away, for the title, length and sizes. Typing asks nothing until you choose **Continue**. Then choose what you want:

- **Whole video** saves an MP4 at up to 1080p. **Smaller file** stays within 720p. If the site offers no H.264 copy, Momentsnip converts the video, which takes longer.
- **Part of it** saves 1–60 seconds between the times you enter.
- **Sound only** saves an M4A, or an MP3 for older players.

Every choice asks for a new file name and folder. The bar shows the data received, then any conversion and the final check of the file. **Cancel** stops the job and leaves nothing behind. A download that arrives incomplete is refused, never saved short. Whole videos and sound can be up to 8 GiB and stop after two minutes without new data. HDR, live, protected and sign-in videos are refused, and so are posts with several videos. The library stays closed while a download runs. There is no queue, playlist or image download.

These downloads were tested against a local test server with made-up media, not against each public site. Saves of whole videos and sound from the six services are unproven.

If the site cannot provide a part, choose Open my copy instead and select a copy you may use. This keeps your start and end times without requesting the link. Use a copy with the same timing. Reposts may start later, change speed or use a different cut. The trimmer rejects a file that ends before the selection, but it cannot verify that the pictures match. Check the preview before saving.

YouTube takes an HTTPS watch, youtu.be, Shorts, embed or YouTube Music link, and a finished live stream. To open the verified video automatically in the local editor, check Open in Tiltup after saving. This option starts off.

The other five services are experimental. Use a full Twitch VOD or clips.twitch.tv link, X status, Instagram Reel or post, TikTok video or Reddit comments link. Mobile addresses of these sites work too. Short share links such as vm.tiktok.com, redd.it or t.co don’t: open one in your browser and copy the full address. Online requests contact the selected service and its media hosts. Account-only videos and live streams are unsupported. Multi-video posts may yield only the first item. Some sites offer no compatible public format. Reddit may require sign-in even for public posts. Try Fast copy in Chrome first. Desktop cannot reuse your signed-in session.

Use this only when the video and service permit downloading. The helper requests a single video by ID from the selected site and its media servers, which receive normal connection data including your IP address. No browser profile, playlist, sign-in or live capture. The local helper may fetch extra media around the selection. Review the cut before sharing. YouTube and Twitch VOD target up to 1080p. Other services can use portrait sources up to 1920 pixels high. A part targets H.264 and up to 128 MiB. Clips with audio use stereo or mono AAC. A confirmed silent video can save without audio and shows “No sound”. Availability can change. Public playback does not guarantee saving.

Link downloads need FFmpeg, yt-dlp and Node.js 22 or later. **Set up** gets the missing ones, as described below. Tested with [yt-dlp 2026.12.12](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12) and Node 24. Before it uses a link, Momentsnip runs `yt-dlp.exe --version` without a window or network access. It refuses an older release or a file that doesn't report a yt-dlp version, and the setup card says which. If you add yt-dlp.exe yourself, download it only from the official releases page, because Momentsnip does not check a file you supply.

A plain MP4 or similar file comes in up to four parts at once, over HTTPS, with the curl that is part of Windows. `momentsnip-curl.exe` does this and must stay beside the app. If a site refuses parts, the download carries on over one connection. Streams made of many small pieces come the way yt-dlp fetches them. How much time this saves depends on the site and your connection.

## Setting up the tools

Momentsnip needs FFmpeg for every video, and yt-dlp and Node.js for links. None of them is in this archive. If any is missing, the start or link screen lists it with the total download size. The start screen gets FFmpeg alone, which is all you need for files you have. The link screen gets what links need too, about 219 MB for all three:

| Tool | Version | Download | From |
| --- | --- | --- | --- |
| FFmpeg | 9.0.2 essentials, GPL version 3 | 109 MB | github.com/GyanD/codexffmpeg |
| yt-dlp | 2026.12.12 | 23 MB | github.com/yt-dlp/yt-dlp |
| Node.js | 24.24.0 | 87 MB | nodejs.org |

Those sites receive normal connection data, including your IP address. Each file must match the exact size and SHA-256 written into this build, or it is deleted and not used. The tools go in `%LOCALAPPDATA%\Momentsnip\Tools` for your account only. Nothing is added to PATH and no administrator rights are needed. **Cancel** removes a part-finished download. To remove the tools, delete that folder.

**A newer yt-dlp.** Sites change, and links can stop working until yt-dlp catches up. Open **Help** and choose **Check for a newer version**. Momentsnip never checks by itself. It asks only the official yt-dlp releases page on GitHub, and it uses a newer build only if the file matches the SHA-256 that the project published for that release and then runs and reports that version. The one you had is kept, so **Go back to the earlier one** works, and if anything fails you keep what you had. The published list comes from the same place as the file, and Momentsnip does not check the list's separate signature. FFmpeg and Node.js always stay at the versions above.

To use your own copies instead, put FFmpeg and Node.js in a folder on PATH, and yt-dlp.exe in the Tools folder. ffmpeg.exe and ffprobe.exe must be together, from the same release, and 9.0 or later. The Tools folder is used first. The automatic setup was tried once with the real files on one computer, and otherwise with made-up ones.

## Run

1. Use Windows 11 x64 with Microsoft Edge WebView2 Runtime. Extract the full archive to a local folder. Keep WebView2Loader.dll beside momentsnip-desktop.exe.
2. Run momentsnip-desktop.exe. If Windows or local policy blocks the app, stop and report it to the test host. Leave security controls enabled.
3. If the start screen says FFmpeg is missing, choose **Set up**. An FFmpeg you supply yourself needs libx264 and AAC support for Precise trim and Compact MP4, libvpx-vp9 and libopus for WebM, and libwebp for WebP pictures. If FFmpeg is there but too old, or Momentsnip can’t check its version, the start screen says so and **Set up** replaces it. Momentsnip also won’t use an FFmpeg in the Tools folder that changed after it was set up.
4. Choose Open video or press Ctrl+O. Use a local MP4, MOV, M4V, MKV or AVI, or a finished WebM recording up to 128 MB. H.264 with AAC sound or none works with all three video modes. Precise trim and Compact MP4 also take HEVC (including iPhone HDR), AV1, VP9, ProRes, MPEG-4, MPEG-2, Motion JPEG and DV, with most kinds of sound, and make a standard H.264 MP4 with AAC, or a WebM if you choose it. HDR becomes standard color. Dolby Vision without a standard layer is refused. This prototype targets one video and the first audio track, without extra subtitle, artwork or chapter tracks.
5. Drag the two yellow times, or click one to type it. Scrub the white line to view a frame, then press I or O to set a boundary. With a time focused, arrows change 100 ms, Shift+arrow changes one second and Alt+arrow changes one millisecond. Enter seconds, mm:ss.sss or h:mm:ss.sss in the time boxes. Enter confirms. Escape restores the previous value. A time past the other end moves the whole clip there and keeps its length. **Undo** or Ctrl+Z takes back a change to the cut, and Ctrl+Y puts it back.
   Paste a timed YouTube watch or youtu.be link or a Twitch VOD link into Start or End to use its t= value. Only the timestamp is used. No video is fetched. Check that your local file starts at the same point as the online video. Ads, edits and stream offsets can shift the timing.
6. Keep Precise trim selected to re-encode the range. Fast copy can keep several seconds of earlier footage in the file. The warning estimates how much is hidden before your selection. Some players reveal it. It is refused when a video can’t be cut near the time you chose, as with slides or a still screen. Avoid Fast copy for sensitive boundaries. Review every output before sharing. **Play clip** or Space plays your selection with sound and stops at its end. Some formats need a moment to get ready first, and long selections play in parts. **Mute** silences it.
7. The button beside **Save** opens the save options. Keep **Video** or choose another format, described below. Save opens a native Save dialog. Pick a new name. The engine refuses to overwrite an existing file even if a Windows dialog asks. Use Cancel export to stop. If you close the window while something is saving or downloading, or with a cut you haven’t saved, Momentsnip asks first. Choose Show in folder when saved.

## GIF, sound and picture

Open any supported video, set the start and end, then choose a format in the save options, beside **Save**. Your original file is never changed.

- **GIF** is silent and plays for up to 30 seconds, or 10 seconds each way with **Back and forth**. Choose the size (320 to 800 px), motion (10, 15 or 25 fps), colors, speed and how it repeats. **File size** makes the picture smaller until the GIF is under 5, 10 or 15 MB. **Preview GIF** makes the real file and shows it with its size before you save.
- **Sound** saves the section as M4A, MP3, WAV or FLAC. WAV and FLAC are 16-bit. Select the whole video to convert all of it.
- **Picture** saves the frame on screen as PNG, JPG or WebP at full size.

A video with few pictures, such as a slide recording, shows and saves the picture that was on screen at that time. If part of a video is damaged, the app says so and you can still save the rest. Reframing and captions are in Tiltup.

## The start screen

**Saved lately** plays one of your five newest clips, and closing it brings you back here. Its pictures are read from this computer, kept in memory and never sent. **Hide my clips** takes them away and stops reading them, which helps when you share your screen. The background is the same foil as the ticket you see the first time you open the app. **Pause motion** holds it still. Both choices are remembered. The motion also stops when the window is not in front, and when Windows is set to show fewer animations.

## Find a moment in a long recording

Local videos of ten minutes or more open with the first 30 seconds selected. Enter a timestamp such as 10:00:03 or paste a timed Twitch link beside **Take 30 s**. Use the overview to move the selection, then trim on the detailed ruler. **Full view** and **Zoom to clip** change the scale. **Select all** changes the cut. Check both times before saving. A local link paste reads the time without sending the URL anywhere.

**Compact MP4** is an optional smaller export for local files and link cuts. It fits within 1280 × 720 or 720 × 1280 and never upscales. It trades detail for space using H.264 with a 2.2 Mbit/s maximum rate and 96 kbit/s AAC when audio is present. A 30-second selection budgets about 9.2 MiB plus a separate 64 MiB free-space reserve. This is an estimate, not a limit. For a limit, use **File size** below. Compact can be larger than an already compressed original. Preserve your original and use **Precise trim** for the full dimensions.

With Precise trim or Compact MP4 you can also choose:

- **File size**: under 10, 20, 25 or 50 MB, for sites and chats with a limit. The picture keeps its size while the limit allows it, then drops to 1080p, 720p, 480p or 360p. The screen says which before you save. A file that still comes out too big is made again, and is never saved over the limit. A selection that can't fit is refused, with the longest one that can.
- **File type**: MP4, or WebM (VP9 with stereo Opus sound). WebM takes longer to save. It doesn't join the library by itself or open in Tiltup.

**Leave the sound out** saves a silent video, and also works with Fast copy.

For **Part of it**, the link helper asks for a section. It may read extra data for seeking and some sites cannot serve sections. Desktop monitors the working folder and stops jobs over 256 MiB of staged data. The saved part can be up to 128 MiB. Network usage can exceed these limits.

**Saving several parts.** The first save asks for a name and folder. After that, move the times and choose **Save next part**: it goes beside the last one, numbered, and never over another file. **Save as…** or Ctrl+Shift+S asks again. Saving the same cut twice also asks. Opening another video starts over.

**Copy the file after saving** is off until you turn it on in the save options or on the link screen, and Momentsnip remembers it. Each save then replaces what was on the clipboard with the new file. If Windows won't take it, the file is still saved and the screen says so.

## Clip library and GIFs

New saves join the library by themselves. So do the videos, GIFs and pictures you save in Chrome, if Momentsnip there can connect to Desktop, whether or not Desktop is open. That needs FFmpeg set up here and room in the library. Without them the file is still saved, and **Add files** takes it later. The extension in the Chrome Web Store doesn't connect yet. Saves from a private window and ZIP files stay out. To stop either, clear **Add new saves here** or **Add new saves from Chrome** in the library. **Add to library** then adds the saves you want. For existing MP4, MOV, M4V, WebM and GIF files, PNG, JPG and WebP pictures, and M4A, MP3, WAV or FLAC sound, open **Library → Add files** and select as many as you like, or drag them in from File Explorer. Click one to play the clip or see the picture large, move through the rest with Page Up and Page Down, or choose **Show in folder**. The library remembers a location. The original stays where it is. There is no folder watch or automatic upload.

**From your phone.** Choose **From phone** in the library and point the phone's camera at the code. The page that opens sends the pictures and videos you choose straight across your Wi-Fi: PNG, JPG, WebP and GIF up to 64 MB each, and MP4 or MOV up to 2 GB. They are saved in `Downloads\Momentsnip` and added to the library, and the new ones are selected when you close the card, so `Ctrl+C` copies them. Pictures in iPhone's HEIC format are refused with advice, because most Windows apps can't open them. Both devices need the same Wi-Fi, and guest networks often keep devices apart. Windows may ask once whether Momentsnip can use the network. Momentsnip never changes the firewall itself.

**Days and lists.** Sorted by **Newest first**, clips sit under the day they were added, and **Select this day** takes all of them. **By kind** and **By site** in the side list fill themselves and appear once there is more than one kind, or a clip with a known site. The sites are YouTube, Twitch, Kick, X, Instagram, TikTok, Reddit and Vimeo. A clip gets one when it was saved from a link, or sent by a version of the Chrome extension that names the site. Clips from before this version have none.

Search takes the words of a file name in any order. It also reads kinds, sites, days and lengths, in English: *twitch videos today*, *sounds over 1 min*, *yesterday*. What it understood shows as labels under the box. A file whose name holds the words is found either way. In a folder with nothing to show, **Search all files** looks through the whole library. You can also star a favorite, or filter by shape, format, length and file availability. Sort by date, size, length or name. **Remove from library** forgets an entry and keeps its file, and **Undo** brings it back. A short note of the file's size and time stays, so Chrome doesn't add it again. If a file was moved, choose **Find…** on its clip and point to where it is now. If a file changed since you added it, **Use as it is now** takes the new one. While a library video is open for trimming, close or replace that trim before moving the file.

Every clip has a menu: the three dots, a right-click or the Menu key. From there you can play, edit, trim, copy, rename or file it. **Rename** changes the name of the file on disk too. Rest the pointer on a picture to see the clip move. The three buttons beside the sort menu change the picture size.

Select one or more thumbnails and choose **Add to folder**, or drag them onto a folder. Hold Shift to pick everything between two clips, or drag a box around several. The bar shows how many you picked and how long they run in total. Inside a folder, holding Shift while you drop moves the clips instead of adding them. Drop on **New folder** to start one, or drag a folder onto another to nest it. **Undo** or Ctrl+Z takes back your last changes, one at a time, up to 30. Create up to 100 folders, four levels deep. A clip can belong to several folders without copying its video. **Unfiled** shows the ones without a folder. **Take out of folder** leaves other memberships in place. The sample gallery in the browser saves its own organization separately.

Older builds can’t read the folder-aware library index. Use this build while the library has folders. Removing every folder with this build returns the index to the old format. Removing a folder keeps all original files.

To review large files, choose **Over 128 MB** and sort by **Largest first**. **Trim smaller** opens the selected video with Compact MP4 checked. Review the selected times and save to a new path. A different file opened normally returns to Precise trim. The size shown in the library is the total of the matching originals. Nothing is automatically deleted to free up space.

To make a GIF from a saved video, choose **Trim** beside it, then **GIF** in the save options. New files start in the original video’s folder. The GIF joins the library, as do the sounds and pictures you save from a video. A WebM video is saved but not added by itself. **Add files** takes it.

**Copy file** places a Windows file reference on the clipboard. On the start screen, point at a clip under **Saved lately** and press Ctrl+C for the same. Paste in File Explorer or another app that accepts files. The receiving app sees the path and can read the file. Keep the file in place until the paste finishes. If the final clipboard write fails, previous clipboard contents can be lost.

The library holds up to 500 entries, each pointing to one file of at most 8 GiB. The Windows user-protected index is under `%LOCALAPPDATA%\com.momentsnip.trim\library-v1`. Once the library holds a picture, the list moves to `clips-v2.bin` in that folder. Older builds keep reading the list they had, so clips you add with an older build after that don't show here. Protection applies to this index. It does not encrypt your video files or isolate software running under your Windows account. Identity, length and modification time checks catch common replacements. They cannot detect every in-place edit with unchanged timestamps. If the index can’t be read, the library says so and offers **Start a new library**. The old index is kept beside the new one.

For optional assistant access, see [the local companion](LOCAL-MCP.md). The app and editor work without it. No MCP host is configured automatically. The [starter pack](LOCAL-MCP.md#browse-the-optional-starter-clips) adds 12 searchable, credited samples with stills and downloads. Only those examples are searchable by an assistant.

## Edit in Tiltup

Choose **Edit in Tiltup** on a saved clip, or tick **Open in Tiltup after saving** before you save. It starts off, and it lasts for this session. If Tiltup already has an edit open, nothing replaces it. Close Tiltup when you're done, and the new clip opens while its save message is still on screen.

Tiltup gets the clip straight from the app, once, without an address or a path. Clips of any size work: a large one is read from the disk as it is needed, not copied into memory. The computer still has to play and make the video. In one test on one computer, trimming and exporting a minute of 1080p50 footage used up to 1.89 GiB of memory. If memory is tight, save the clip, close other apps and try a shorter part.

**Finished videos.** The video goes into your downloads folder under a new name, never over another file, and joins the library unless you turned that off. Tiltup tells you where it went and offers **Show in folder**, **Open** and **Copy**. If the video couldn't be written, Tiltup says so and offers **Save it again**.

**Several clips at once.** Drop more than one video on Tiltup, or a folder of them. **Clips** shows them all. Choose the ones you want, change their shape, colour or look together, and save them all with one button. Each finished video joins the library like any other.

**Coming back.** Tiltup keeps your edit steps for 30 days after your last change, or longer if you choose that in its settings. They can include captions and pictures you added. When you open an edit of a clip that came from Momentsnip, it finds the clip again if the file is still where it was and hasn't changed. If not, or if you put the video into Tiltup yourself, Tiltup asks you to choose it. You can choose several at once. Edits live in this app's own storage, separate from Chrome.

**Captions from speech.** English only. Tiltup asks first, then gets a 79 MB speech model from huggingface.co, which sees your IP address. The model runs on this computer, and your video and its sound are never sent. The part of the app that hears speech may reach that one site and nothing else. Captions you type and subtitle files (.srt or .vtt) need no download.

**Posting.** Tiltup writes the words for your post and saves the video. It doesn't post for you in Desktop. **Open** next to a site opens its upload page in your normal browser. Only pages on this build's own list can open that way: the upload pages of YouTube, TikTok, Instagram and Facebook, TikTok's music terms, and the page that credits the example clip.

**Say what else to change** follows a fixed set of requests, such as "remove 0:02 to 0:04, make it square". It runs on this computer and doesn't watch the video. If Ollama is already running on this computer with the `qwen3:4b` model, you can choose to have it read your words instead. If it isn't sure what you meant, it asks before changing anything. Undo reverses it.

## Limits and privacy

Files are processed locally. For a clip from a site it knows, the library notes the site's name, and nothing else about the page. The names are in `sites-v1.bin` beside the library index, protected the same way, and never leave this computer. Pick a non-synced local destination for private footage. The OS, shell file dialogs, WebView2 and any folder sync client have their own history and data behaviour. FFmpeg needs working space on the output disk. Leave enough for the whole clip plus at least 64 MiB of headroom. The app checks available space while exporting, flushes the verified MP4 to disk and checks space again before publishing the file. If the app closes during a save, its media tools close too, and the unfinished file is cleared the next time Momentsnip starts. A stopped save doesn’t carry on by itself.

The readout reports the selection length. Real output boundaries depend on the source time base, keyframes and codec. In the native test a 25 fps source selected from 3.300 to 7.600 seconds produced 4.280 s of video and 4.300 s of audio. The output decoded. The test did not establish sample-accurate boundaries for other files.

**Temporary files.** While you play or prepare a video, copies go in `%LOCALAPPDATA%\Momentsnip\Temp`. yt-dlp unpacks itself there too. They are removed when you close Momentsnip, or the next time it starts if it was closed suddenly. It only removes copies it can tell are its own and that no other running copy is using.

**Its version** is at the end of **Help**. Momentsnip doesn’t look for updates of itself.

**Outside connections.** Momentsnip connects only when you ask it to: **Set up**, checking for a newer yt-dlp, a link you give it, or the speech model. Links to websites open in your normal browser. Microsoft's WebView2, which draws the windows, may make connections of its own. [PRIVACY.md](PRIVACY.md) lists each connection, and what is kept and for how long.

**Your home network.** While the **From phone** card is open, Momentsnip answers one address on this computer's home network, for the first phone that opens the code. It only takes files in. It never lists or sends any. The address is new each time and stops when you close the card, or after 10 minutes with nothing sent. It is plain HTTP, so someone who can already watch that network's traffic could see what is sent. Use it at home, not on public Wi-Fi.

This build is for supervised testing. An earlier version has been installed, used and removed on a clean Windows 11 in Windows Sandbox, without a network. It has not been tried on a second real computer, on several screens with different scaling, or on a real full disk.

## Credits

Momentsnip Desktop and Tiltup are free software under the GNU Affero General Public License, version 3 or later, and come with no warranty. Your copy has the terms in LICENSE.txt and NOTICE.txt. The packages they use keep their own licences, listed in the Notices folder. Tiltup uses Mediabunny 1.66.4 under MPL 2.0. Notices/SOURCE.txt says where the source of the MPL packages is.

The Momentsnip mark comes from the Momentsnip extension, under Apache 2.0. LICENSE-MARK.txt names its owner. Nunito is bundled under the SIL Open Font License. See OFL-Nunito.txt.
