# Momentsnip Desktop with Tiltup

Trim a video in Momentsnip and open the result in Tiltup to make a vertical MP4. Both windows run from one Windows application. You can use a local file without a browser extension or an account.

## Windows 11 x64 preview

[Download version 0.1.45](https://github.com/Aron-Chu/momentsnip-desktop/releases/tag/v0.1.45) · [Start here](desktop/START-HERE.md) · [Desktop guide](desktop/README.md)

Choose the installer for Start menu shortcuts or extract the portable ZIP. Run `momentsnip-desktop.exe` to trim a clip or `momentsnip-desktop.exe --tiltup` to open the editor. Keep the extracted files together.

Use a copy of a clip you can share or edit. Trimming needs FFmpeg. Setup can download it separately. Links are experimental and need two more tools. Leave the optional Chrome preview connection unchecked unless you have the matching test extension. The public extension is separate.

## Code signing policy

This preview is **unsigned**. Windows may show an unknown publisher warning. Leave Windows security enabled. If Windows blocks the file, stop. Compare the SHA-256 of the download with the release checksums using `Get-FileHash` in PowerShell. Checksums help detect changed downloads but do not authenticate the publisher.

We applied to SignPath Foundation for both tools. Approval is pending. See the [signing workflow and verification steps](signing/README.md). Release builds should come from reviewed source, with the binaries, installer and uninstaller checked before publication.

## Privacy

Desktop works with local video files and stores library information on your PC. Links contact the selected site and its media hosts. Tool setup and update checks contact the sites the tools come from. Captions from speech fetch a speech model, and your video stays on your PC. Typed changes can go to an AI model that already runs on your PC, if you choose it. While the From phone card is open, your PC accepts files from one phone on your home network. The optional browser connection passes a video address and time range. [The privacy page](desktop/PRIVACY.md) lists every connection and what is kept. Review [how the local companion works](desktop/LOCAL-MCP.md) before connecting an agent. Avoid synced folders for sensitive footage. See the [Desktop guide](desktop/README.md) for tool sources and storage details.

## Build from source

On Windows, run `npm ci --ignore-scripts` in `frontend`, then `./package.ps1` in `desktop` using PowerShell. See [build requirements and tests](desktop/BUILDING.md). This repository contains the desktop app and the editor code used by its desktop build.

## License

Code is licensed under [AGPL-3.0-or-later](LICENSE). See [NOTICE](NOTICE) for trademarks and other licenses, [media credits](frontend/src/beta/MEDIA-NOTICE.txt) and [third-party source locations](desktop/Notices/SOURCE.txt).
