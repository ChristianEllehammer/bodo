# This fork

Improvements to [brijr/bodo](https://github.com/brijr/bodo), tried here and then offered back.

| Branch | What it is | Address |
| --- | --- | --- |
| `main` | Identical to brijr's. Never commit here. | |
| `fix/…`, `feat/…` | One improvement each, started from `main`. These become pull requests to brijr. | |
| `dev` | Everything in progress, with demo data | http://127.0.0.1:4420 |
| `uat` | What is being tried before release | http://127.0.0.1:4430 |
| `production` | brijr's latest plus approved improvements. Releases come from here. | http://127.0.0.1:4440 |

The files in `fork/` and `.github/workflows/fork.yml` live on `dev`, `uat` and `production` only,
so they never end up in a pull request to brijr.

## Run the copies

`fork/lane.sh start|stop|restart|status [dev|uat|production]`

Each keeps its data in `~/.bodo-lanes/<name>` and has no link to T3. The everyday Bodo is separate:
`~/.bodo`, port 4406, running brijr's version. Never run `bodo service install` from a copy, because
it would take over the everyday Bodo's background service.

### On a phone

Each copy has a private Tailscale address, reachable only by devices signed in to the owner's Tailscale.
Open it in Safari, then Share → Add to Home Screen.

| Copy | Name on the phone | Colour | Tailscale port |
| --- | --- | --- | --- |
| everyday Bodo | Bodo | black | 8443 |
| `dev` | Bodo Dev | orange | 8445 |
| `uat` | Bodo UAT | purple | 8444 |
| `production` | Bodo Prod | green | 8446 |

To add one:

1. `tailscale serve --bg --https=<port> http://127.0.0.1:<the copy's local port>`
2. Save the address it prints in `~/.bodo-lanes/<copy>/url`, then `fork/lane.sh restart <copy>`

To take it away: `tailscale serve --https=<port> off`. The computer must be awake. Tailscale
remembers the addresses after a reboot.

The label at the top also names the version, for example `UAT · 1.2.0-beta (90)`; see Versions below.
`lane.sh status` shows the same (for the folder as it is now, which a running copy picks up when
restarted).

The name, icon and label come from `fork/brand/`, applied when `BODO_LANE` is set (lane.sh does that).
`fork/brand/make-icons.sh` redraws the icons.

### Start a copy at login (macOS, off by default)

`fork/lane.sh autostart dev|uat|production on|off|status`

`on` adds a login item, `~/Library/LaunchAgents/com.christianellehammer.bodo-<copy>.plist`, which runs
`lane.sh start <copy>` from that copy at each login, and once right away. It logs to
`~/.bodo-lanes/<copy>/autostart.log` (the server itself to `run.log` there). If the start fails, for
example because the network is not up yet, it tries again every 30 seconds. Once it has started the
copy it does not restart it, so `lane.sh stop` still works. While the login item is loaded,
`lane.sh start` and `restart` go through it, so the server does not die with the shell that asked.

`off` removes that file and nothing else: a running copy keeps running, and data and logs stay.
Run `on` again if bun or the worktrees move.

### Preview one open change

`fork/preview.sh add <pr> [git-ref]` and `fork/preview.sh remove <pr>`

`add` puts a pull request to brijr, on its own, on the phone as **Bodo PR <n>** (pink), with the same
made-up demo data as dev. It uses local port 4500+10n and Tailscale port 8500+n, and starts at login
like the others. With a git ref it previews that instead, under the number you give. Run `add` again to update
it. `remove` takes away the address, login item and folder; its data stays in `~/.bodo-lanes/pr-<n>`.
Only preview your own code: it runs on this Mac.
A preview's build number counts only its own changes, so do not compare it with the other copies.

## Move work along

1. Start an improvement from `main`: `git switch -c fix/something upstream/main`
2. Merge it into `dev`. When it works, merge `dev` into `uat`. When approved, merge `uat` into `production`.
3. Open the pull request to brijr from the improvement's own branch, never from `dev`, `uat` or `production`.
   For a new feature or a design change, open an issue there first.

To hold one improvement back, merge the other branches into `uat` one by one instead of all of `dev`.

## Show before and after

Every visible change needs a before image, an after image and one image with both. Bug fixes also need
videos of the bug and of the fix. Use the same steps and demo data for both sides, and record headless.
Store them on the `evidence` branch under `pr-<number>/` and show them in the pull request.

## Take in brijr's changes

`git fetch upstream`, fast-forward `main`, then merge `main` into `dev` and move it along as above.

## Versions

A version reads `major.minor.patch (build)`, for example `1.2.0 (90)`.

- **major** for a change that breaks how you use it, **minor** for new features, **patch** for fixes.
- **build** counts every change, so a higher number is newer.
- `-beta` (UAT, or production running something unreleased) and `-dev` (dev and previews) mean
  not released. No suffix means stable: exactly a published release.

`fork/VERSION` holds the next version; after a release the patch number counts up by itself. Change
the file for a new minor or major version. This is the fork's own numbering, separate from brijr's.
The first two releases, `v0.1.0-fork.1` and `.2`, count as 1.0.0 and 1.1.0.

## Release

Tag a commit on `production` as `fork-v<version>`, for example `fork-v1.2.0`, and push the tag. GitHub
runs the checks and prepares a draft release. It becomes public only when it is published by hand
on the Releases page. Rebuild the copies afterwards (`fork/lane.sh restart`) so they drop `-beta`.
