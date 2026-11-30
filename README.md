# Bot Kanban

Bot Kanban brings Orca bot items together in a sidebar and a wide editor tab. Filter by bot, move between the four lanes, or check the status bar for the latest counts of items in progress, waiting, or needing your attention.

The sidebar's **넓은 탭** button, the status bar item, and **Bot Kanban: 넓은 탭으로 보드 열기 (Open Wide Board Tab)** in the Command Palette open the bundled `board.bot-kanban`. These actions leave the files in your current workspace untouched. If no workspace holds the board file, Orca opens the plugin folder as a workspace. For Git installs, this is a version-specific folder in your Orca profile. After an update, use the same button or command to open the current board. Older folder workspaces can point to versions Orca has removed.

## Install

Requires Orca 1.4.274 or later with plugins enabled. The wide board and sidebar require the desktop app. Run the commands on the Orca host.

```sh
orca plugin install pbzweihander/orca-bot-kanban
```

Orca selects the newest version tag and pins the install to its commit. If the repository has no version tag, Orca uses the default branch. Bot Kanban runs a trusted worker, so the first command displays the publisher, source, requested access, and an approval command. Review those details, then rerun the command Orca prints with its exact `--approve` fingerprint. The installed key is `pbzweihander.bot-kanban`.

## Update and uninstall

Update Bot Kanban with `orca plugin update pbzweihander.bot-kanban`, or update all plugins with `orca plugin update --all`. An install that tracks version tags moves to the newest tag when updated. Orca retains approval for updates from the same source that request no additional access. Changes such as adding a capability, command, panel, or shortcut can require a fresh approval. Review the changes and run the approval command Orca prints. The current version remains available while approval is pending.

Run `orca plugin uninstall pbzweihander.bot-kanban` to remove the Git install and its board cache.

## Permissions

| Access | Purpose |
| --- | --- |
| `agent:read` | Receive Orca's agent status events to refresh the board. |
| `storage:own` | Cache the last board snapshot in the plugin's own storage so a temporary read failure can keep the last available data visible. |
| `trusted-worker` execution | Run the Orca CLI on the host to list bots and their items and to open the wide board. This execution mode can run local code with the permissions of the Orca process. |

The board reads existing Orca items. Its cache can contain bot names, item titles, and statuses.

## Develop

Clone the repository and run these commands from its root. Use the approval command printed by Orca to start the worker. The development key is `local.bot-kanban`.

```sh
orca plugin dev load .
```

Orca watches the folder during development. Use `orca plugin dev reload .` to reload manually or `orca plugin dev unload .` to stop using the checkout. If both the development and Git versions are active, each has its own worker, panel, and status bar item. Run `orca plugin dev unload local.bot-kanban` when switching back to the Git version.

To check changes, run the following commands from the repository root. The type check requires TypeScript on your PATH.

```sh
orca plugin types .
tsc -p . --noEmit
orca plugin validate .
orca plugin test .
orca plugin check .
```

The project is licensed under the [MIT License](LICENSE).

The board icon is derived from Lucide's [square-kanban](https://lucide.dev/icons/square-kanban) under the [ISC license](assets/LUCIDE-LICENSE).
