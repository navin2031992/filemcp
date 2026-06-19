# Sample Prompts — File Reader MCP

A ready-to-use prompt library for the File Reader MCP server.
Copy any prompt into Claude and it will use the MCP tools to answer.

---

## Directory Exploration

```
Show me the full directory structure of my project.
```

```
Give me a tree view of the docs folder, 3 levels deep.
```

```
List all files and folders in the root. Group by type.
```

```
What's inside the config folder?
```

```
Show me everything inside src including hidden files.
```

---

## Finding Files

```
Find all Markdown files in the project.
```

```
Find every JSON config file.
```

```
List all OneNote files (.one) anywhere in the directory.
```

```
Find all files named README (any extension).
```

```
Show me every log file.
```

```
Find all Python scripts under the scripts folder.
```

```
Find files modified recently — list them with their dates.
```

```
Are there any .env files in this project?
```

```
Find all Excel spreadsheets and Word documents.
```

```
List every SQL file in the database folder.
```

---

## Reading Files

```
Read the README.md file and summarise it in 3 bullet points.
```

```
Show me the contents of package.json.
```

```
Read the main config file and list every setting it defines.
```

```
Open the file at docs/architecture/overview.md and explain the architecture.
```

```
Read the .env file and tell me which environment variables are configured
(do not display the actual values).
```

```
Read notes/meeting-notes.one and summarise the key discussion points.
```

```
Read the changelog and list what changed in the last 3 releases.
```

```
Open the requirements.txt file. Are there any outdated or unusual packages?
```

```
Read src/index.js and explain what this module does.
```

```
Read all files in the config folder and compare their settings.
```

---

## OneNote Files

```
Find all my OneNote files and list them.
```

```
Read my OneNote notebook at Notes/Work/Projects.one and summarise the content.
```

```
Search across all OneNote files for mentions of "budget".
```

```
What topics are covered in my OneNote file at Notebooks/Meeting Notes.one?
```

```
Read every .one file in the Notes folder and give me a combined summary.
```

---

## Searching Content

```
Search all files for the word "TODO" and list where they appear.
```

```
Find every file that mentions "API_KEY" or "SECRET".
```

```
Search for "deprecated" across all source code files.
```

```
Which files reference the function "getUserById"?
```

```
Find all places where "localhost:3000" appears.
```

```
Search for "FIXME" or "HACK" comments across the whole project.
```

```
Which files contain the word "password"? List the line numbers.
```

```
Find all files that import or require "axios".
```

```
Search for any hardcoded IP addresses in the codebase.
(use regex mode) /search_content pattern: /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/
```

```
Find everywhere "database" is mentioned across docs and config files.
```

---

## File Metadata & Info

```
What is the size of the data folder?
```

```
When was the file src/index.js last modified?
```

```
Get info on the reports folder — how many files are in it?
```

```
Which file in the project is the largest?
```

```
Show me the creation and modification dates of all files in the archive folder.
```

---

## Analysis & Summarisation

```
Read all the files in docs/ and give me a high-level overview of what's documented.
```

```
Find every config file and tell me: what environment is this project configured for?
```

```
Read the test folder. What test cases exist and what do they cover?
```

```
Look at all the Markdown files and build a table of contents for the project docs.
```

```
Read all files in the meeting-notes folder and give me a timeline of decisions made.
```

```
Find and read the database schema files. Describe the data model.
```

```
Scan all source files for any commented-out code blocks and list them.
```

```
Read the project files and identify any files that look like they contain sensitive data.
```

---

## Comparison & Cross-File Queries

```
Read both config/development.json and config/production.json.
What settings differ between them?
```

```
Compare the contents of v1/api.js and v2/api.js. What changed?
```

```
Read all files named "schema" and tell me if they are consistent with each other.
```

```
Find every place "maxRetries" is set across all config files. Are the values consistent?
```

---

## Project Onboarding

```
I just joined this project. Read the README, package.json, and any docs files,
then give me a 5-minute onboarding summary: what the project does, how to run it,
and what the main components are.
```

```
Read all markdown files in the docs folder and create a structured knowledge base summary.
```

```
Look at the folder structure and read the main entry-point files.
What tech stack is this project using?
```

```
Find and read the contributing guide, code of conduct, and any setup docs.
Summarise the workflow for making a contribution.
```

---

## Compliance & Audit

```
Search all files for any hardcoded credentials, tokens, or secrets.
```

```
Find every TODO and FIXME in the codebase. Group them by file.
```

```
Scan all config and environment files. Are there any keys or passwords stored in plain text?
```

```
Read all license files and list the open-source licenses this project uses.
```

```
Search for any references to deprecated APIs or libraries across source files.
```

---

## Tips

- **Relative paths** — always use paths relative to the configured root, e.g. `docs/guide.md` not `C:\full\path`.
- **Regex search** — wrap your pattern in `/` to use regex mode: `/error|warn|fail/`
- **Literal search** — no slashes needed; the search is a plain string match by default.
- **OneNote** — content is extracted via string scanning; results may be partial for large notebooks.
- **Large files** — text files over 5 MB are automatically truncated; use `search_content` to find specific sections.
