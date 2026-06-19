# File Reader MCP Server

A local MCP (Model Context Protocol) server that gives AI assistants **sandboxed, read-only access** to any directory tree on your machine. Supports all common file types including **OneNote** (`.one`, `.onetoc2`).

---

## Features

| Tool | What it does |
|---|---|
| `browse_directory` | List files & folders with sizes, dates, file-class |
| `get_tree` | ASCII directory tree up to configurable depth |
| `read_file` | Read any file — text as UTF-8, OneNote via string extraction, binary as base64 |
| `get_file_info` | Metadata: size, dates, type, extension |
| `find_files` | Search by name pattern (`*`, `?`) and/or extension |
| `search_content` | Full-text / regex search across all readable files |

### Supported file classes

| Class | Examples |
|---|---|
| **text** | `.js .ts .py .md .txt .json .yaml .csv .sql .html .xml .sh` … |
| **onenote** | `.one .onetoc2 .onepkg` |
| **office** | `.docx .xlsx .pptx .doc .xls .ppt .odt` |
| **image** | `.png .jpg .gif .svg .webp .heic` |
| **media** | `.mp3 .mp4 .wav .mov .mkv` |
| **archive** | `.zip .rar .7z .tar .gz` |
| **pdf** | `.pdf` |
| **binary** | anything else |

Text files are returned as UTF-8. OneNote files are parsed via string scanning (extracts readable text from the binary). All other types return metadata and/or base64 within size limits.

---

## Security

- **Read-only** — no write, delete, rename, or execute operations are exposed.
- **Path-sandboxed** — every path you pass is resolved relative to `BASE_PATH`. Any attempt to escape (via `../..`, absolute paths, symlinks that leave the root) is blocked and returns an error.
- **No shell execution** — the server never calls `exec`, `spawn`, or any shell command.
- **No network** — transport is stdio only; the server is never reachable over the network.
- **Minimal dependencies** — only `@modelcontextprotocol/sdk` (0 vulnerabilities per `npm audit`).

---

## Requirements

- **Node.js** 18 or later
- **npm** 8 or later

---

## Installation

```powershell
# 1. Enter the server directory
cd C:\NewInitiatives\mcp\filemcp2

# 2. Install the single dependency
npm install

# 3. Verify no vulnerabilities
npm audit
```

---

## Configuration

The server needs to know which directory to serve. Set this in **one** of three ways (highest priority first):

### Option A — Environment variable (recommended)
```powershell
$env:FILE_MCP_BASE_PATH = "C:\YourData\ProjectDocs"
node index.js
```

### Option B — Command-line argument
```powershell
node index.js --path="C:\YourData\ProjectDocs"
```

### Option C — Current working directory (fallback)
```powershell
cd "C:\YourData\ProjectDocs"
node "C:\NewInitiatives\mcp\filemcp2\index.js"
```

---

## Claude Code / Claude Desktop Setup

Add the server to your MCP configuration so Claude can use it automatically.

### Claude Desktop (`claude_desktop_config.json`)

Location: `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "file-reader": {
      "command": "node",
      "args": ["C:\\NewInitiatives\\mcp\\filemcp2\\index.js"],
      "env": {
        "FILE_MCP_BASE_PATH": "C:\\YourData\\ProjectDocs"
      }
    }
  }
}
```

### Claude Code (`.claude/settings.json` or `settings.local.json`)

```json
{
  "mcpServers": {
    "file-reader": {
      "command": "node",
      "args": ["C:\\NewInitiatives\\mcp\\filemcp2\\index.js", "--path=C:\\YourData\\ProjectDocs"]
    }
  }
}
```

Restart Claude after editing the config.

---

## Serving multiple directories

Run multiple instances, each with a different name and path:

```json
{
  "mcpServers": {
    "projects": {
      "command": "node",
      "args": ["C:\\NewInitiatives\\mcp\\filemcp2\\index.js"],
      "env": { "FILE_MCP_BASE_PATH": "C:\\Work\\Projects" }
    },
    "notes": {
      "command": "node",
      "args": ["C:\\NewInitiatives\\mcp\\filemcp2\\index.js"],
      "env": { "FILE_MCP_BASE_PATH": "C:\\Users\\YourName\\Documents\\OneNote" }
    }
  }
}
```

---

## Usage examples (natural language prompts)

Once connected, ask Claude:

```
Show me the directory structure of my project.

List all the markdown files.

Read the file at docs/architecture/overview.md

Find all files with extension .one

Search for the word "budget" across all files.

What files were modified this week? (use find_files then get_file_info)

Read my OneNote file at Notes/meeting-notes.one
```

---

## Tool reference

### `browse_directory`
```
path        — relative path to a folder (default: root)
showHidden  — include dot-files (default: false)
```

### `get_tree`
```
path        — subtree root (default: root)
depth       — max depth 1–8 (default: 5)
showHidden  — include dot-files (default: false)
```

### `read_file`
```
path        — relative file path (required)
encoding    — utf8 | latin1 | ascii (default: utf8, text files only)
```

### `get_file_info`
```
path        — file or folder path (required)
```

### `find_files`
```
path        — search root (default: root)
namePattern — filename with * / ? wildcards, e.g. "report*" or "*.one"
extensions  — array of extensions without dot, e.g. ["md","txt","one"]
limit       — max results (default: 50)
```

### `search_content`
```
pattern         — literal string or /regex/ (required)
path            — search root (default: root)
caseInsensitive — default: true
maxResults      — max matching files (default: 20)
```

---

## OneNote notes

OneNote `.one` files are proprietary binary files. This server extracts readable text via:

1. UTF-16LE string scanning (Windows native encoding)
2. ASCII string scanning (min 8 printable characters)

Results are deduplicated and returned with a note about completeness. Full fidelity parsing of OneNote files requires Microsoft's OneNote API or the OneNote desktop app.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `ERROR: BASE_PATH does not exist` | Set `FILE_MCP_BASE_PATH` to a real path or pass `--path=` |
| `Path resolves outside the allowed directory` | The path you passed escapes the root — use a relative path |
| `Cannot find module '@modelcontextprotocol/sdk'` | Run `npm install` in the server directory |
| OneNote file shows no extracted text | The file may be empty, encrypted, or use a newer binary format |
| Large file returns truncated content | Text reads are capped at 5 MB; use `search_content` to locate specific sections |
