# Study Workspace for CNED

A desktop app for reading and studying CNED course PDFs: tabs, split screen, highlights saved into the PDF, search in every PDF, night mode, and more.

> Not an official CNED product. It only reads the PDFs already on your computer.

## Install

1. Download `Study-Workspace-Setup-x.y.z.exe` from the [latest release](https://github.com/ZeyFlexYT/cnedworkspace/releases/latest).
2. Run it. Windows may show **"Windows protected your PC"** because the app isn't signed: click **More info → Run anyway**.
3. On first launch, pick your CNED folder.

The app updates itself: new versions download in the background, and you get a "Restart" button when one is ready.

## Develop

```powershell
npm install
npm start
```

## Release a new version

1. Raise `"version"` in `package.json` (e.g. `1.0.0` → `1.1.0`).
2. Build and publish to GitHub Releases (needs a GitHub token in `GH_TOKEN`):

```powershell
$env:GH_TOKEN = "<your token>"; npm run release
```

3. On GitHub, open the new **draft** release, write what changed (this text is shown in the app's "What's new"), and click **Publish release**. Nobody gets the update until you publish.

Installed copies find the update on their next start.
