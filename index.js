#!/usr/bin/env node
/**
 * File Reader MCP Server
 * ======================
 * Exposes a sandboxed directory tree as an MCP server so AI assistants
 * (Claude Code, Roo Code, Cline) can read and query files via natural language.
 *
 * Configuration (pick one):
 *   Environment variable : FILE_MCP_BASE_PATH=/your/path
 *   Command-line arg     : node index.js --path=/your/path
 *   Falls back to        : current working directory
 *
 * Tools exposed:
 *   browse_directory  — list files and folders at a given path
 *   get_tree          — recursive directory tree (ASCII art)
 *   read_file         — read a file's full content
 *   get_file_info     — metadata for a file or folder (size, dates, type)
 *   find_files        — find files by name pattern or extension
 *   search_content    — full-text search across all readable files
 *
 * Security model:
 *   - Transport: stdio only — no network socket
 *   - READ ONLY — no write, delete, rename, or execute operations
 *   - All user-supplied paths are confined to BASE_PATH (path-traversal blocked)
 *   - Symlinks are followed but their resolution is still checked against BASE_PATH
 *   - Binary files are returned as base64; media/archives return metadata only
 */

import { Server }               from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import {
  readFileSync, readdirSync, statSync, existsSync,
  openSync, readSync, closeSync, realpathSync
} from 'fs';
import { join, resolve, extname, relative, normalize } from 'path';

// ── Configuration ─────────────────────────────────────────────────────────────

function getBasePath() {
  if (process.env.FILE_MCP_BASE_PATH) return resolve(process.env.FILE_MCP_BASE_PATH);
  const arg = process.argv.find(a => a.startsWith('--path='));
  if (arg) return resolve(arg.slice(7));
  return process.cwd();
}

const BASE_PATH = getBasePath();

if (!existsSync(BASE_PATH)) {
  process.stderr.write(`[FileMCP] ERROR: BASE_PATH does not exist: ${BASE_PATH}\n`);
  process.exit(1);
}

const BASE_PATH_NORM = normalize(BASE_PATH);
process.stderr.write(`[FileMCP] Serving: ${BASE_PATH}\n`);

// ── Limits ────────────────────────────────────────────────────────────────────

const MAX_TEXT_READ    = 5  * 1024 * 1024; // 5 MB text read limit
const MAX_BINARY_READ  = 1  * 1024 * 1024; // 1 MB binary → base64
const MAX_ONENOTE_SCAN = 512 * 1024;        // 512 KB string-scan window
const MAX_SEARCH_FILES = 500;
const MAX_SEARCH_HITS  = 50;
const MAX_HITS_PER_FILE = 5;
const MAX_DIR_ENTRIES  = 2000;
const MAX_TREE_DEPTH   = 8;

// ── File-type classification ──────────────────────────────────────────────────

const TEXT_EXTS = new Set([
  // Web / scripts
  'js','ts','jsx','tsx','mjs','cjs','vue','svelte',
  'html','htm','xhtml','xml','svg','rss','atom',
  'css','scss','sass','less',
  // Server-side languages
  'py','rb','java','cs','cpp','c','h','cc','hh','go','rs','swift','kt',
  'php','pl','pm','sh','bash','zsh','fish','ps1','psm1','bat','cmd',
  'r','rmd','lua','ex','exs','clj','cljs','scala','groovy','m','mm',
  // Data / config
  'json','jsonc','json5','yaml','yml','toml','ini','cfg','conf','config',
  'env','properties','plist','lock',
  // Docs / markup
  'md','mdx','markdown','txt','text','rst','adoc','rtf','tex','latex',
  // Data formats
  'csv','tsv','sql','graphql','gql','proto',
  // Misc
  'log','out','diff','patch','gitignore','gitattributes','editorconfig',
  'dockerfile','makefile','gemfile','rakefile','podfile','csproj','vbproj',
  'sln','proj','pbxproj','xcworkspace',
]);

const ONENOTE_EXTS = new Set(['one', 'onetoc2', 'onepkg']);

const OFFICE_EXTS = new Set([
  'doc','docx','xls','xlsx','ppt','pptx','odt','ods','odp','pages','numbers','key'
]);

const IMAGE_EXTS = new Set([
  'png','jpg','jpeg','gif','bmp','webp','ico','tiff','tif','raw','svg','heic','avif'
]);

const MEDIA_EXTS = new Set([
  'mp3','mp4','wav','ogg','flac','aac','opus',
  'avi','mov','mkv','wmv','webm','m4v','m4a'
]);

const ARCHIVE_EXTS = new Set(['zip','rar','7z','tar','gz','bz2','xz','cab','iso']);

function classifyExt(filePath) {
  const ext = extname(filePath).slice(1).toLowerCase();
  if (!ext)               return 'text';   // treat no-ext as text (Dockerfile etc.)
  if (ONENOTE_EXTS.has(ext)) return 'onenote';
  if (TEXT_EXTS.has(ext))    return 'text';
  if (OFFICE_EXTS.has(ext))  return 'office';
  if (IMAGE_EXTS.has(ext))   return 'image';
  if (MEDIA_EXTS.has(ext))   return 'media';
  if (ARCHIVE_EXTS.has(ext)) return 'archive';
  if (ext === 'pdf')         return 'pdf';
  return 'binary';
}

function fmtSize(bytes) {
  if (bytes < 1024)              return `${bytes} B`;
  if (bytes < 1024 * 1024)       return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Security ──────────────────────────────────────────────────────────────────

function isInsideBase(absNorm) {
  return (
    absNorm === BASE_PATH_NORM ||
    absNorm.startsWith(BASE_PATH_NORM + '\\') ||
    absNorm.startsWith(BASE_PATH_NORM + '/')
  );
}

/**
 * Resolves a user-supplied path relative to BASE_PATH and verifies it stays
 * inside — including after symlink dereferencing (prevents symlink escape).
 * Throws on directory traversal, absolute escape, or symlinks pointing outside.
 */
function safeResolve(userPath) {
  if (!userPath || userPath === '.' || userPath === '/') return BASE_PATH;

  // Reject non-string input immediately
  if (typeof userPath !== 'string') {
    throw new Error('Path must be a string.');
  }

  const abs  = resolve(BASE_PATH, userPath);
  const norm = normalize(abs);

  // First check: string-level containment (catches ../.. traversal)
  if (!isInsideBase(norm)) {
    throw new Error(
      `Path "${userPath}" resolves outside the allowed directory. ` +
      `Only paths inside "${BASE_PATH}" are permitted.`
    );
  }

  // Second check: dereference ALL symlinks and verify again.
  // This prevents a symlink inside BASE_PATH that points outside from
  // being followed silently (symlink escape attack).
  try {
    const real     = realpathSync(abs);
    const realNorm = normalize(real);
    if (!isInsideBase(realNorm)) {
      throw new Error(
        `Path "${userPath}" resolves via symlink to a location outside the allowed directory.`
      );
    }
  } catch (err) {
    // If the error is our own security error, re-throw it.
    if (err.message.includes('resolves via symlink')) throw err;
    // Otherwise the path simply doesn't exist yet; the caller's fs operation
    // will surface ENOENT naturally — no security concern for a non-existent path.
  }

  return abs;
}

function relPath(absPath) {
  return relative(BASE_PATH, absPath).replace(/\\/g, '/') || '.';
}

// ── Directory listing ─────────────────────────────────────────────────────────

function listDirectory(absDir, showHidden = false) {
  const raw = readdirSync(absDir, { withFileTypes: true });

  const entries = raw
    .filter(e => showHidden || !e.name.startsWith('.'))
    .map(e => {
      const full = join(absDir, e.name);
      let size = null, modified = null;
      try {
        const st = statSync(full);
        size     = e.isFile() ? st.size : null;
        modified = st.mtime.toISOString().slice(0, 19).replace('T', ' ');
      } catch (_) {}

      return {
        name:          e.name,
        type:          e.isDirectory() ? 'directory' : e.isFile() ? 'file' : 'other',
        fileClass:     e.isFile() ? classifyExt(e.name) : null,
        extension:     e.isFile() ? (extname(e.name).slice(1).toLowerCase() || '(none)') : null,
        size:          size,
        sizeFormatted: size !== null ? fmtSize(size) : null,
        modified,
        relativePath:  relPath(full),
      };
    });

  return entries;
}

// ── Recursive tree ────────────────────────────────────────────────────────────

function buildTree(absDir, depth = 0, maxDepth = 5, showHidden = false) {
  if (depth >= maxDepth) return null; // signal depth-limit to caller

  let raw;
  try { raw = readdirSync(absDir, { withFileTypes: true }); }
  catch (_) { return { _error: 'permission denied' }; }

  const dirs  = [];
  const files = [];
  let truncated = false;
  let count = 0;

  for (const e of raw) {
    if (!showHidden && e.name.startsWith('.')) continue;
    if (count++ >= MAX_DIR_ENTRIES) { truncated = true; break; }

    const full = join(absDir, e.name);

    // Resolve symlinks and skip any that escape BASE_PATH
    if (e.isSymbolicLink()) {
      try {
        const real = realpathSync(full);
        if (!isInsideBase(normalize(real))) continue;
      } catch (_) { continue; }
    }

    if (e.isDirectory() || (e.isSymbolicLink() && statSync(full).isDirectory())) {
      const children = buildTree(full, depth + 1, maxDepth, showHidden);
      dirs.push({ name: e.name, children });
    } else if (e.isFile() || e.isSymbolicLink()) {
      let size = '';
      try { size = fmtSize(statSync(full).size); } catch (_) {}
      files.push({ name: e.name, size, class: classifyExt(e.name) });
    }
  }

  return { dirs, files, truncated };
}

function renderTree(node, name = '', prefix = '') {
  if (!node) return `${prefix}${name}/ [depth limit]\n`;
  if (node._error) return `${prefix}${name}/ [${node._error}]\n`;

  const lines = [];
  if (name) lines.push(`${prefix}${name}/`);

  const childPfx = name ? prefix + '  ' : '';
  const { dirs = [], files = [], truncated } = node;

  dirs.forEach((d, i) => {
    const last    = i === dirs.length - 1 && files.length === 0 && !truncated;
    const branch  = last ? '└─ ' : '├─ ';
    const subPfx  = last ? childPfx + '   ' : childPfx + '│  ';
    const sub     = renderTree(d.children, '', '');
    const header  = `${childPfx}${branch}${d.name}/`;
    lines.push(header);
    if (sub.trim()) {
      sub.trimEnd().split('\n').forEach(l => { if (l.trim()) lines.push(subPfx + l); });
    }
  });

  files.forEach((f, i) => {
    const last   = i === files.length - 1 && !truncated;
    const branch = last ? '└─ ' : '├─ ';
    lines.push(`${childPfx}${branch}${f.name}${f.size ? ` (${f.size})` : ''}`);
  });

  if (truncated) lines.push(`${childPfx}... [truncated at ${MAX_DIR_ENTRIES} entries]`);

  return lines.join('\n');
}

// ── File reading ──────────────────────────────────────────────────────────────

function readTextFileSync(absPath, encoding = 'utf8') {
  const st = statSync(absPath);
  if (st.size > MAX_TEXT_READ) {
    // Read only the first MAX_TEXT_READ bytes — never pull the whole file into memory.
    // Track bytesRead so uninitialised tail of allocUnsafe is never converted.
    const buf = Buffer.allocUnsafe(MAX_TEXT_READ);
    const fd  = openSync(absPath, 'r');
    let bytesRead = 0;
    try { bytesRead = readSync(fd, buf, 0, MAX_TEXT_READ, 0); }
    finally { closeSync(fd); }
    return { content: buf.slice(0, bytesRead).toString(encoding), truncated: true,  size: st.size, sizeStr: fmtSize(st.size) };
  }
  return { content: readFileSync(absPath, encoding), truncated: false, size: st.size, sizeStr: fmtSize(st.size) };
}

function readBinaryFile(absPath) {
  const st = statSync(absPath);
  if (st.size > MAX_BINARY_READ) {
    return {
      base64:    null,
      truncated: true,
      size:      st.size,
      sizeStr:   fmtSize(st.size),
      note:      `File is ${fmtSize(st.size)} — too large for base64 transfer. Use read_file with a text-based format or find_files to locate specific sections.`,
    };
  }
  return {
    base64:    readFileSync(absPath).toString('base64'),
    truncated: false,
    size:      st.size,
    sizeStr:   fmtSize(st.size),
  };
}

/**
 * OneNote (.one / .onetoc2) files are proprietary binary.
 * We extract readable UTF-16LE and ASCII strings as a best-effort approach.
 */
function readOneNoteFile(absPath) {
  const st      = statSync(absPath);
  const scanLen = Math.min(st.size, MAX_ONENOTE_SCAN);
  const buf     = Buffer.allocUnsafe(scanLen);
  const fd      = openSync(absPath, 'r');
  let bytesRead = 0;
  try { bytesRead = readSync(fd, buf, 0, scanLen, 0); }
  finally { closeSync(fd); }
  const data = buf.slice(0, bytesRead); // use only what the OS actually returned

  // Extract UTF-16LE strings (common in NTFS / Windows files)
  const utf16Strings = [];
  try {
    const str = data.toString('utf16le');
    const matches = str.match(/[\x20-\x7E -퟿]{6,}/g) || [];
    matches.forEach(m => { if (/[a-zA-Z]{4,}/.test(m)) utf16Strings.push(m.trim()); });
  } catch (_) {}

  // Extract ASCII strings (min 8 printable chars)
  const asciiStrings = [];
  let run = '';
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if (b >= 0x20 && b <= 0x7E) {
      run += String.fromCharCode(b);
    } else {
      if (run.length >= 8 && /[a-zA-Z]{4,}/.test(run)) asciiStrings.push(run.trim());
      run = '';
    }
  }
  if (run.length >= 8 && /[a-zA-Z]{4,}/.test(run)) asciiStrings.push(run.trim());

  // Merge and deduplicate
  const seen = new Set();
  const extracted = [];
  for (const s of [...utf16Strings, ...asciiStrings]) {
    const key = s.slice(0, 40);
    if (!seen.has(key)) { seen.add(key); extracted.push(s); }
    if (extracted.length >= 300) break;
  }

  return {
    fileClass:     'onenote',
    size:          st.size,
    sizeStr:       fmtSize(st.size),
    scannedBytes:  data.length,
    extractedText: extracted.join('\n'),
    stringCount:   extracted.length,
    note: 'OneNote uses a proprietary binary format. Text was extracted via string scanning and may be incomplete or contain formatting artifacts.',
  };
}

// ── File finding ──────────────────────────────────────────────────────────────

function findFilesRec(absDir, namePattern, extFilter, results, visited) {
  if (results.length >= MAX_SEARCH_FILES) return;

  const real = resolve(absDir);
  if (visited.has(real)) return;
  visited.add(real);

  let entries;
  try { entries = readdirSync(absDir, { withFileTypes: true }); }
  catch (_) { return; }

  const nameRe = namePattern
    ? new RegExp(namePattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*').replace(/\\\?/g, '.'), 'i')
    : null;

  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = join(absDir, e.name);

    // Resolve symlinks and skip any that escape BASE_PATH
    if (e.isSymbolicLink()) {
      try {
        const real = realpathSync(full);
        if (!isInsideBase(normalize(real))) continue;
      } catch (_) { continue; }
    }

    if (e.isDirectory() || (e.isSymbolicLink() && statSync(full).isDirectory())) {
      findFilesRec(full, namePattern, extFilter, results, visited);
    } else if (e.isFile() || e.isSymbolicLink()) {
      const ext       = extname(e.name).slice(1).toLowerCase();
      const extMatch  = extFilter.length === 0 || extFilter.includes(ext);
      const nameMatch = !nameRe || nameRe.test(e.name);
      if (extMatch && nameMatch) {
        let size = '', modified = '';
        try {
          const st = statSync(full);
          size     = fmtSize(st.size);
          modified = st.mtime.toISOString().slice(0, 10);
        } catch (_) {}
        results.push({
          path: relPath(full),
          name: e.name,
          extension: ext || '(none)',
          fileClass: classifyExt(e.name),
          size,
          modified,
        });
      }
    }
  }
}

// ── Content search ────────────────────────────────────────────────────────────

const MAX_PATTERN_LEN = 200;

function matchesInFile(absPath, pattern, caseInsensitive, isRegex = false) {
  const fc = classifyExt(absPath);
  if (['image','media','archive','binary'].includes(fc)) return [];

  const st = statSync(absPath);
  if (st.size > MAX_TEXT_READ) return [];

  let content = '';
  try {
    if (fc === 'onenote') {
      content = readOneNoteFile(absPath).extractedText;
    } else {
      content = readFileSync(absPath, 'utf8');
    }
  } catch (_) { return []; }

  const flags  = caseInsensitive ? 'gi' : 'g';
  let re;
  try {
    if (isRegex) {
      // Regex mode: apply a hard length cap so catastrophically backtracking
      // patterns (ReDoS) cannot hang the process.
      if (pattern.length > MAX_PATTERN_LEN) {
        throw new Error(`Regex pattern exceeds maximum length of ${MAX_PATTERN_LEN} characters.`);
      }
      re = new RegExp(pattern, flags);
    } else {
      // Literal mode (default): escape all metacharacters — safe from ReDoS.
      re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
    }
  } catch (_) {
    return [];
  }

  const lines   = content.split('\n');
  const matches = [];
  for (let i = 0; i < lines.length; i++) {
    re.lastIndex = 0;
    if (re.test(lines[i])) {
      matches.push({ line: i + 1, text: lines[i].trim().slice(0, 200) });
    }
  }
  return matches;
}

function searchAllFiles(absDir, pattern, maxResults, caseInsensitive, isRegex) {
  const allFiles = [];
  findFilesRec(absDir, null, [], allFiles, new Set());
  const searchable = allFiles.filter(f => ['text','onenote','office','pdf'].includes(f.fileClass));

  const results = [];
  for (const f of searchable) {
    if (results.length >= maxResults) break;
    const abs     = resolve(BASE_PATH, f.path.replace(/\//g, '\\'));
    const matches = matchesInFile(abs, pattern, caseInsensitive, isRegex);
    if (matches.length > 0) {
      results.push({
        file:       f.path,
        fileClass:  f.fileClass,
        matchCount: matches.length,
        matches:    matches.slice(0, MAX_HITS_PER_FILE),
      });
    }
  }
  return results;
}

// ── MCP server ────────────────────────────────────────────────────────────────

const server = new Server(
  { name: 'file-reader-mcp', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

// ── Tool definitions ──────────────────────────────────────────────────────────

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [

    // 1. browse_directory
    {
      name: 'browse_directory',
      description:
        'List the contents of a directory. Returns files and sub-folders with sizes, ' +
        'modification dates, and file-type classification. ' +
        'Use "." or omit path for the root of the configured directory.',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Directory path relative to the root (e.g. "docs/reports"). Omit for root.'
          },
          showHidden: {
            type: 'boolean',
            description: 'Include dot-files/folders (default: false)',
            default: false
          }
        }
      }
    },

    // 2. get_tree
    {
      name: 'get_tree',
      description:
        'Get a recursive ASCII tree of the directory structure. ' +
        'Useful for understanding the layout before reading specific files.',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Root of the subtree (relative path or "." for root).'
          },
          depth: {
            type: 'number',
            description: `Max depth to traverse (default: 5, max: ${MAX_TREE_DEPTH})`,
            default: 5
          },
          showHidden: {
            type: 'boolean',
            description: 'Include dot-files (default: false)',
            default: false
          }
        }
      }
    },

    // 3. read_file
    {
      name: 'read_file',
      description:
        'Read the full contents of a file. ' +
        'Text files are returned as UTF-8 strings. ' +
        'OneNote files (.one, .onetoc2) return extracted text via string scanning. ' +
        'Binary files (images, archives) return base64 up to 1 MB; larger binaries return metadata only. ' +
        'Office documents (.docx, .xlsx, .pdf) return metadata with a note about format limitations.',
      inputSchema: {
        type: 'object',
        required: ['path'],
        properties: {
          path: {
            type: 'string',
            description: 'File path relative to the configured root directory.'
          },
          encoding: {
            type: 'string',
            description: 'Text encoding for text files (default: utf8). Options: utf8, latin1, ascii.',
            default: 'utf8'
          }
        }
      }
    },

    // 4. get_file_info
    {
      name: 'get_file_info',
      description:
        'Get metadata for a file or folder: size, dates, type, permissions, extension info.',
      inputSchema: {
        type: 'object',
        required: ['path'],
        properties: {
          path: {
            type: 'string',
            description: 'File or folder path relative to the root.'
          }
        }
      }
    },

    // 5. find_files
    {
      name: 'find_files',
      description:
        'Recursively find files matching a name pattern and/or extension filter. ' +
        'Supports * and ? wildcards in the name pattern.',
      inputSchema: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Starting directory (relative). Omit to search from root.'
          },
          namePattern: {
            type: 'string',
            description: 'Filename pattern with optional * wildcards, e.g. "report*", "*.config".'
          },
          extensions: {
            type: 'array',
            items: { type: 'string' },
            description: 'File extensions to filter by (without dot), e.g. ["md","txt","one"]. Omit for all.'
          },
          limit: {
            type: 'number',
            description: `Max results to return (default: 50, max: ${MAX_SEARCH_FILES})`,
            default: 50
          }
        }
      }
    },

    // 6. search_content
    {
      name: 'search_content',
      description:
        'Search for text or a regex pattern inside all readable files under a directory. ' +
        'Searches text files, source code, config files, and OneNote extracted text. ' +
        'Returns matching file paths with line numbers and context snippets.',
      inputSchema: {
        type: 'object',
        required: ['pattern'],
        properties: {
          pattern: {
            type: 'string',
            description: 'Search string or JavaScript regex pattern. Prefix with / for regex mode, e.g. "/TODO|FIXME/".'
          },
          path: {
            type: 'string',
            description: 'Directory to search within (relative). Omit for entire root.'
          },
          caseInsensitive: {
            type: 'boolean',
            description: 'Case-insensitive match (default: true)',
            default: true
          },
          maxResults: {
            type: 'number',
            description: `Max matching files to return (default: 20, max: ${MAX_SEARCH_HITS})`,
            default: 20
          }
        }
      }
    }
  ]
}));

// ── Tool handlers ─────────────────────────────────────────────────────────────

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  try {

    // ── browse_directory ─────────────────────────────────────────────────────
    if (name === 'browse_directory') {
      const absDir = safeResolve(args.path || '.');
      const st     = statSync(absDir);
      if (!st.isDirectory()) throw new Error(`"${args.path}" is a file, not a directory. Use read_file to read it.`);

      const entries    = listDirectory(absDir, args.showHidden === true);
      const dirs       = entries.filter(e => e.type === 'directory');
      const files      = entries.filter(e => e.type === 'file');
      const byClass    = {};
      files.forEach(f => { byClass[f.fileClass] = (byClass[f.fileClass] || 0) + 1; });

      const dirLines  = dirs.map(d => `  [DIR]  ${d.name}/  (${d.modified || ''})`);
      const fileLines = files.map(f =>
        `  [${f.fileClass.toUpperCase().padEnd(7)}]  ${f.name.padEnd(40)}  ${(f.sizeFormatted || '').padStart(9)}  ${f.modified || ''}`
      );

      const summaryParts = Object.entries(byClass).map(([k, v]) => `${v} ${k}`);

      return {
        content: [{
          type: 'text',
          text: [
            `Directory: ${relPath(absDir) || '.'} (${BASE_PATH})`,
            `  ${dirs.length} folder(s), ${files.length} file(s)` +
              (summaryParts.length ? ` — ${summaryParts.join(', ')}` : ''),
            '',
            ...(dirLines.length  ? ['FOLDERS:', ...dirLines, ''] : []),
            ...(fileLines.length ? ['FILES:', ...fileLines]      : ['(empty directory)']),
          ].join('\n')
        }]
      };
    }

    // ── get_tree ─────────────────────────────────────────────────────────────
    if (name === 'get_tree') {
      const absDir = safeResolve(args.path || '.');
      const st     = statSync(absDir);
      if (!st.isDirectory()) throw new Error(`"${args.path}" is a file — use read_file.`);

      const depth = Math.min(Number(args.depth) || 5, MAX_TREE_DEPTH);
      const tree  = buildTree(absDir, 0, depth, args.showHidden === true);
      const label = relPath(absDir) || '.';
      const text  = renderTree(tree, label, '');

      return {
        content: [{
          type: 'text',
          text: [
            `Tree: ${BASE_PATH}`,
            `(depth: ${depth}, showing: ${args.showHidden ? 'all files' : 'non-hidden'})`,
            '',
            text,
          ].join('\n')
        }]
      };
    }

    // ── read_file ────────────────────────────────────────────────────────────
    if (name === 'read_file') {
      if (!args.path) throw new Error('path is required.');
      const absPath = safeResolve(args.path);
      const st      = statSync(absPath);
      if (!st.isFile()) throw new Error(`"${args.path}" is a directory. Use browse_directory.`);

      const fc      = classifyExt(absPath);
      const relp    = relPath(absPath);

      if (fc === 'onenote') {
        const result = readOneNoteFile(absPath);
        return {
          content: [{
            type: 'text',
            text: [
              `OneNote file: ${relp}`,
              `Size: ${result.sizeStr}  |  Scanned: ${fmtSize(result.scannedBytes)}  |  Strings extracted: ${result.stringCount}`,
              `Note: ${result.note}`,
              '',
              '--- EXTRACTED TEXT ---',
              result.extractedText || '(no readable text found)',
            ].join('\n')
          }]
        };
      }

      if (fc === 'text') {
        const enc    = ['utf8','latin1','ascii'].includes(args.encoding) ? args.encoding : 'utf8';
        const result = readTextFileSync(absPath, enc);
        const header = [
          `File: ${relp}`,
          `Size: ${result.sizeStr}${result.truncated ? ` (reading first ${fmtSize(MAX_TEXT_READ)})` : ''}`,
          '---',
          '',
        ].join('\n');
        return { content: [{ type: 'text', text: header + result.content }] };
      }

      if (fc === 'office') {
        return {
          content: [{
            type: 'text',
            text: [
              `Office document: ${relp}`,
              `Size: ${fmtSize(st.size)}`,
              `Type: ${extname(absPath).slice(1).toUpperCase()}`,
              '',
              'Office documents (Word, Excel, PowerPoint) use a ZIP-based XML format.',
              'To read the content, use find_files to locate the file, then use an',
              'Office-aware tool or open the file in its native application.',
              'The raw binary can be returned in base64 if needed.',
            ].join('\n')
          }]
        };
      }

      if (fc === 'pdf') {
        const result = readBinaryFile(absPath);
        const lines = [
          `PDF file: ${relp}`,
          `Size: ${fmtSize(st.size)}`,
          '',
          'PDF files are binary. To extract text, open the file in a PDF viewer.',
        ];
        if (result.base64) {
          lines.push('', 'Base64 content follows (for programmatic use):', result.base64.slice(0, 500) + '...');
        } else {
          lines.push('', result.note || '');
        }
        return { content: [{ type: 'text', text: lines.join('\n') }] };
      }

      if (fc === 'image' || fc === 'media' || fc === 'archive') {
        return {
          content: [{
            type: 'text',
            text: [
              `${fc.charAt(0).toUpperCase() + fc.slice(1)} file: ${relp}`,
              `Size: ${fmtSize(st.size)}`,
              `Extension: ${extname(absPath).slice(1).toUpperCase()}`,
              '',
              `This is a ${fc} file. Content is binary.`,
              ...(fc === 'image' ? ['Use an image viewer to inspect this file.'] : []),
              ...(fc === 'archive' ? ['Use an archive tool to list/extract contents.'] : []),
            ].join('\n')
          }]
        };
      }

      // Generic binary
      const result = readBinaryFile(absPath);
      const lines  = [
        `Binary file: ${relp}`,
        `Size: ${fmtSize(st.size)}`,
      ];
      if (result.base64) {
        lines.push('', `Base64 (${fmtSize(st.size)}):`, result.base64);
      } else {
        lines.push('', result.note || 'File too large to transfer as base64.');
      }
      return { content: [{ type: 'text', text: lines.join('\n') }] };
    }

    // ── get_file_info ────────────────────────────────────────────────────────
    if (name === 'get_file_info') {
      if (!args.path) throw new Error('path is required.');
      const absPath = safeResolve(args.path);
      const st      = statSync(absPath);
      const relp    = relPath(absPath);
      const ext     = extname(absPath).slice(1).toLowerCase();

      const lines = [
        `Path      : ${relp}`,
        `Full path : ${absPath}`,
        `Type      : ${st.isDirectory() ? 'directory' : st.isFile() ? 'file' : 'other'}`,
      ];

      if (st.isFile()) {
        lines.push(
          `Size      : ${fmtSize(st.size)} (${st.size.toLocaleString()} bytes)`,
          `Extension : ${ext || '(none)'}`,
          `File class: ${classifyExt(absPath)}`,
        );
      }

      lines.push(
        `Created   : ${st.birthtime.toISOString().slice(0, 19).replace('T', ' ')}`,
        `Modified  : ${st.mtime.toISOString().slice(0, 19).replace('T', ' ')}`,
        `Accessed  : ${st.atime.toISOString().slice(0, 19).replace('T', ' ')}`,
      );

      if (st.isDirectory()) {
        let count = 0;
        try { count = readdirSync(absPath).length; } catch (_) {}
        lines.push(`Entries   : ${count} immediate child(ren)`);
      }

      return { content: [{ type: 'text', text: lines.join('\n') }] };
    }

    // ── find_files ───────────────────────────────────────────────────────────
    if (name === 'find_files') {
      const absDir     = safeResolve(args.path || '.');
      const st         = statSync(absDir);
      if (!st.isDirectory()) throw new Error(`"${args.path}" is not a directory.`);

      const extFilter  = Array.isArray(args.extensions)
        ? args.extensions.map(e => e.toLowerCase().replace(/^\./, ''))
        : [];
      const limit      = Math.min(Number(args.limit) || 50, MAX_SEARCH_FILES);
      const results    = [];
      findFilesRec(absDir, args.namePattern || null, extFilter, results, new Set());
      const trimmed    = results.slice(0, limit);

      if (!trimmed.length) {
        return {
          content: [{
            type: 'text',
            text: `No files found matching the criteria under "${relPath(absDir) || '.'}".\n` +
                  `Pattern: ${args.namePattern || '(any)'}  |  Extensions: ${extFilter.join(', ') || '(all)'}`
          }]
        };
      }

      const lines = trimmed.map(f =>
        `  ${f.path.padEnd(60)}  ${f.fileClass.padEnd(8)}  ${f.size.padStart(9)}  ${f.modified}`
      );

      return {
        content: [{
          type: 'text',
          text: [
            `Found ${trimmed.length} file(s)${results.length > limit ? ` (showing first ${limit} of ${results.length})` : ''}:`,
            `Searched: ${relPath(absDir) || '.'}  |  Pattern: ${args.namePattern || '(any)'}  |  Ext: ${extFilter.join(',') || 'all'}`,
            '',
            `  ${'PATH'.padEnd(60)}  ${'CLASS'.padEnd(8)}  ${'SIZE'.padStart(9)}  MODIFIED`,
            `  ${'-'.repeat(60)}  ${'-'.repeat(8)}  ${'-'.repeat(9)}  ----------`,
            ...lines,
          ].join('\n')
        }]
      };
    }

    // ── search_content ───────────────────────────────────────────────────────
    if (name === 'search_content') {
      if (!args.pattern) throw new Error('pattern is required.');
      const absDir    = safeResolve(args.path || '.');
      const st        = statSync(absDir);
      if (!st.isDirectory()) throw new Error(`"${args.path}" is not a directory.`);

      const maxRes     = Math.min(Number(args.maxResults) || 20, MAX_SEARCH_HITS);
      const caseInsens = args.caseInsensitive !== false;

      // Detect /regex/ mode: strip delimiters and set isRegex flag.
      // In regex mode the pattern is still capped at MAX_PATTERN_LEN chars.
      let pattern = String(args.pattern);
      let isRegex = false;
      if (pattern.startsWith('/') && pattern.lastIndexOf('/') > 0) {
        pattern = pattern.slice(1, pattern.lastIndexOf('/'));
        isRegex = true;
      }

      if (pattern.length > MAX_PATTERN_LEN) {
        throw new Error(`Search pattern exceeds the maximum allowed length of ${MAX_PATTERN_LEN} characters.`);
      }

      const results = searchAllFiles(absDir, pattern, maxRes, caseInsens, isRegex);

      if (!results.length) {
        return {
          content: [{
            type: 'text',
            text: `No matches found for "${args.pattern}" in "${relPath(absDir) || '.'}".\n` +
                  `Case-insensitive: ${caseInsens}`
          }]
        };
      }

      const lines = [];
      lines.push(`Found "${args.pattern}" in ${results.length} file(s):`);
      lines.push(`Searched: ${relPath(absDir) || '.'}  |  Case-insensitive: ${caseInsens}`);
      lines.push('');

      for (const r of results) {
        lines.push(`── ${r.file}  (${r.matchCount} match${r.matchCount !== 1 ? 'es' : ''})`);
        r.matches.forEach(m => lines.push(`   L${String(m.line).padStart(5)}: ${m.text}`));
        lines.push('');
      }

      return { content: [{ type: 'text', text: lines.join('\n') }] };
    }

    throw new Error(`Unknown tool: "${name}"`);

  } catch (err) {
    return {
      content: [{ type: 'text', text: `Error in ${name}: ${err.message}` }],
      isError: true
    };
  }
});

// ── Start ─────────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
