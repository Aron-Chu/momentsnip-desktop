# Use an assistant with Momentsnip (MCP)

This is optional. Momentsnip and Tiltup work without it.
In a trusted MCP host, select a local stdio server and use the absolute path to
`momentsnip-mcp.exe` as the command. Leave arguments empty. Run Desktop and the
host under the same Windows account with the same local app data directory.
It adds itself to no assistant, opens no network port and needs no account. A host may forward tool results to its own model provider.

## Try one clip

1. Open Desktop, choose **Library** and use **Add files** or select a saved clip. Choose **Offer to assistant**, then **Offer for 10 minutes** for one video up to 128 MiB.
2. Call `inspect_offered_clip` with `{}`. Its text contains JSON with
   `offerId`, `width`, `height`, `durationMs` and `expiresAtMs` (Unix milliseconds).
3. Call `open_in_tiltup` with only the returned `offerId` in the arguments object.
   Success means **pending user review**. Choose **Check for request** in Desktop. Review the filename in the Windows dialog and choose Yes or No.
   Desktop owns confirmation, file checks and opening Tiltup.

```text
No offer -> Desktop offers one clip -> one matching request -> Desktop takes it once
                |                            |                         |
                +-- expiry / revoke / exit --+                         +-- confirm or decline
                              |                                         |
                         no live offer                           no reusable offer
```

A new offer invalidates the old ID. A busy mailbox can reject a call.
Inspect again or re-offer in Desktop after an error. No tool lists your library,
accepts paths or commands, reads your media, or reports that an editor opened.

Stop sharing or close the library to withdraw an offer. Approval after expiration has no effect. A declined or consumed request requires a fresh offer. Desktop never opens another project over an active Tiltup edit.

## Example local host configuration

For a client that uses `mcpServers`, replace the example path with the extracted binary. No token, browser session or network port is needed. Only add this to a trusted host you control. If you only want to trim or copy files, leave this step out.

```json
{
  "mcpServers": {
    "momentsnip": {
      "command": "C:\\path\\to\\momentsnip-mcp.exe",
      "args": []
    }
  }
}
```

Try asking your assistant to “Check the duration of the clip I offered in Momentsnip, then request that Desktop open it in Tiltup.” The companion cannot export a file, write your clipboard or inspect your library.

## Browse the optional starter clips

The separate starter pack contains nine sample MP4s and three GIFs. Extract it beside `momentsnip-desktop.exe` so the application directory contains `Samples/index.html` and `Samples/media/`. In Desktop open **Library → Samples**. Try “waves” with the GIFs filter, or choose Portrait and send **After dark** to Tiltup. **Copy file** copies a file reference. **Add to library** saves a reference in your own index. Leave the pack in place for that reference to work. **Your clips** returns to your personal library.

You can also open `Samples/index.html` in a browser without an assistant. Use **Save MP4** or **Save GIF** to download a copy. **Copy still** copies a single PNG. For credit and modifications see `Samples/media/NOTICE.txt`.

To make the same samples available in a local assistant, place the `Samples` directory beside `momentsnip-mcp.exe`. Set `"args": ["--samples"]` in the configuration above and restart the companion. This explicitly adds two tools and 12 read-only [MCP resources](https://modelcontextprotocol.io/specification/2026-07-28/server/resources). A connected host can receive and forward the complete samples. These are separate from the personal library and require no Desktop offer.

* Ask “Find a short GIF of waves. Show me a still before I download it.” Call `search_starter_clips` with `{"query":"waves","format":"gif"}`. All words must match. The optional `shape` filter accepts `portrait` or `landscape`.
* Call `preview_starter_clip` with `{"id":"coast-loop"}` for its WebP still, credit and file reference. In a host with resource support, read `momentsnip://samples/coast.gif` for the exact GIF. If the host has no download action, open `Samples/index.html#clip/coast-loop` in a browser and save it there.
* To disable this, remove `--samples` and restart the companion. With the option enabled, a missing or changed file can prevent startup. Use a fresh copy of the matching pack. Extra files never enter search. The binary checks the built-in SHA-256 for every allowed MP4, GIF and still before serving the bytes.

The companion does not install or execute the gallery. The named files in `Samples/media` are the only sample files it reads. Use the gallery from a trusted copy of the pack.

## Local boundary

The fixed directory is `%LOCALAPPDATA%\com.momentsnip.trim\assistant-v1`.
Windows CNG generates independent 128-bit random identifiers. The private token
and clip ID stay in Desktop memory. The two JSON records contain only the
inspection fields or the offer and request IDs. Each is limited to 512 bytes
on read. Writers create new records exclusively. A file lock serializes access.
Windows removes the offer when its Desktop handle closes. A crash can leave a
request record until the next offer. The old request cannot match a new offer.
Junctions and other reparse points are rejected.

The Windows user profile is the trust boundary. Processes with access to that
directory can read or fabricate metadata or queue a request. The directory does
not authenticate a particular assistant. Desktop must independently match its
in-memory selection and require the user's approval. Keep the host and Desktop
at normal user privileges.

## Protocol

The companion implements [MCP stdio](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports)
with [2026-07-28 request metadata](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning),
[discovery](https://modelcontextprotocol.io/specification/2026-07-28/server/discover),
[tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
and the [2025-11-25 initialization handshake](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle).
Send one UTF-8 JSON-RPC message per line. An unterminated final message or a
line exceeding 64 KiB including its newline closes the server without executing
that message. Closing stdin ends the process.
