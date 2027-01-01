# Signing Momentsnip Desktop and Tiltup

**Status**  Signing is disabled pending Foundation approval. Both shortcuts launch the same program. The [Windows workflow](../.github/workflows/windows.yml) never publishes or changes a GitHub Release.

## Release path

```text
Build from the selected main commit on GitHub Windows runners
  -> test and package the unsigned preview
  -> manual request + enabled repository + main only
  -> SignPath approval for three programs and the uninstaller
  -> verify each file, rebuild the portable ZIP and embed the uninstaller
  -> SignPath approval for the complete installer
  -> verify again, calculate SHA-256 and upload the signed artifact

Rejected, expired, mismatched or missing signature -> stop before final upload
```

The preview artifact stays unsigned. The two short-lived SignPath inputs are intermediate files, never release downloads. The Microsoft loader, external media tools, Chrome extension and web app are outside the signing requests.

## After Foundation approval

1. Confirm the [Foundation terms](https://signpath.org/terms) and [GitHub integration](https://docs.signpath.io/trusted-build-systems/github). Enable MFA, document the responsible maintainers and approvers, and update the homepage and release policy with the approved credit and privacy information. Grant the SignPath GitHub App access to this repository only if required by onboarding.
2. Configure the trusted build system for this repository, the Windows workflow and main branch. Require GitHub-hosted runners and human production approval. Have SignPath review [parts.xml](parts.xml) and [installer.xml](installer.xml) as two ZIP artifact configurations. Require timestamped Authenticode signatures. The first request contains exactly four PE files and the second contains setup.exe.
3. In [Settings → Environments → signpath](https://github.com/Aron-Chu/momentsnip-desktop/settings/environments), confirm that main is the only allowed branch and no tags are allowed. Set the following environment values. Keep the submitter separate from approval authority.

| Environment setting | Value |
| --- | --- |
| Secret `SIGNPATH_API_TOKEN` | SignPath submitter token restricted to this project and policy |
| Variable `SIGNPATH_ORGANIZATION_ID` | Assigned organization ID |
| Variable `SIGNPATH_PROJECT_SLUG` | Shared project slug |
| Variable `SIGNPATH_POLICY_SLUG` | Approved signing policy slug |
| Variable `SIGNPATH_PARTS_SLUG` | Artifact configuration using parts.xml |
| Variable `SIGNPATH_INSTALLER_SLUG` | Artifact configuration using installer.xml |
| Variable `SIGNPATH_CERT_SHA256` | SHA-256 fingerprint of the approved leaf signing certificate, 64 hex characters without spaces or colons |

4. Verify the certificate fingerprint independently with SignPath. For a trusted DER certificate file, use `Get-FileHash -Algorithm SHA256`. Recheck on certificate renewal. Never put the token in source, workflow inputs or logs.
5. Set the **repository** Actions variable `SIGNPATH_ENABLED` to `true` last. To stop new signing jobs, set it to `false`. This does not revoke an outstanding request.
6. Open [Windows preview](https://github.com/Aron-Chu/momentsnip-desktop/actions/workflows/windows.yml), choose **Run workflow**, select **main**, and check the production signing box. Confirm the source commit and review the two requests in order in SignPath. Each can wait up to one hour. An unchecked box or disabled flag produces only the preview.
7. Use only the final `signed-windows-x64-<commit>-<attempt>` artifact after both jobs pass. Verify checksums, then test installation on a clean Windows machine. Check the installer, installed uninstaller, app and both helpers with `Get-AuthenticodeSignature`. Confirm the expected publisher and timestamp. Test both shortcuts, save a clip, export a vertical MP4, then uninstall. Publish only after review, including the matching third-party sources and updated signing policy.

## Local checks

From the repository root after building a preview, put the portable preview ZIP in `out`. Run the installer builder with `--export-uninstaller uninstall.exe` as in the Windows workflow, then run `python -I signing/test_package.py`. The checks use no credential and send nothing to SignPath. A live signature and the Foundation configuration can only be validated after onboarding.
