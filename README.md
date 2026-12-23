# n8n-nodes-google-vertex-context-cache

**Automatic Explicit Context Caching for Google Vertex AI Gemini Models in n8n — with Full AI Agent Tool Calling, Scheduled Windows, One-Time Expiry, and Gemini 3 `thoughtSignature` Support.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![n8n Community Node](https://img.shields.io/badge/n8n-Community%20Node-FF6D5A.svg)](https://docs.n8n.io/integrations/community-nodes/)
[![Zero Runtime Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](#architecture--security)

**`n8n-nodes-google-vertex-context-cache`** provides the **Google Vertex Chat Model (Auto Cache)** sub-node (`AiLanguageModel`)—a drop-in replacement for n8n's built-in Google Vertex Chat Model inside **AI Agent (v3+)** and LLM chains. It automatically creates, reuses, extends, and invalidates **Google Vertex AI Explicit Context Caches** over direct Vertex AI REST APIs while keeping full dynamic tool calling, structured outputs, and multimodal inputs intact.

---

## Table of Contents

- [Why Use Auto-Cache Instead of the Built-In Vertex Node?](#why-use-auto-cache-instead-of-the-built-in-vertex-node)
- [Key Features](#key-features)
- [What Gets Cached vs. What Stays Dynamic](#what-gets-cached-vs-what-stays-dynamic)
- [Caching Modes Explained](#caching-modes-explained)
- [Installation](#installation)
- [Google Cloud Setup & IAM Permissions](#google-cloud-setup--iam-permissions)
- [Node Parameters Reference](#node-parameters-reference)
- [Verifying Cache Hits on Google Cloud](#verifying-cache-hits-on-google-cloud)
- [Architecture & Security](#architecture--security)
- [Troubleshooting & Best Practices](#troubleshooting--best-practices)
- [Local Development & Testing](#local-development--testing)
- [License](#license)

---

## Why Use Auto-Cache Instead of the Built-In Vertex Node?

If your n8n **AI Agent** uses a large static **System Message** (company docs, product catalogs, SOPs, FAQ knowledge bases, few-shot examples) and multiple **Tools**, sending those 5,000–100,000+ static tokens uncached on every user turn is slow and expensive.

| Capability | Built-In Google Vertex Chat Model | Google Vertex Chat Model (Auto Cache) |
| --- | --- | --- |
| Explicit Vertex AI Context Caching (`/cachedContents`) | No (implicit only) | **Automatic create, reuse & TTL extend** |
| Scheduled & One-Time Caching Windows | No | **Yes (AM/PM, timezone & overnight wrap)** |
| Works with AI Agent Dynamic Tools + Caching | N/A | **Yes (direct REST, no `RunnableBinding` issues)** |
| Gemini 3 `thoughtSignature` Tool Round-Trips | Partial / SDK-dependent | **Preserved verbatim on parallel calls** |
| 0-Argument Tool Schema Handling | Can fail validation | **Automatically omits empty `parameters`** |
| `global` Endpoint Host (`aiplatform.googleapis.com`) | Fixed/limited | **Automatic `global` vs `{region}-` routing** |
| Zero Third-Party Runtime Dependencies | No | **Yes (Node.js built-ins only)** |

---

## Key Features

- **Drop-In `AiLanguageModel` Sub-Node:** Connects directly to n8n **AI Agent (v3+)**, **Structured Output Parser**, **Chat Memory**, fallback model slots, and multimodal base64 image/audio inputs (`inlineData`).
- **Four Flexible Caching Modes:** `Off`, `Always (24/7)`, `Scheduled Window` (with timezone, active days & overnight wrap-around), and `One-Time (Until Date & Time)` (with clean 12-hour AM/PM controls).
- **Automatic Content Fingerprinting:** Computes a deterministic 16-character SHA-256 hash over `{ projectId, region, modelName, cacheVersionKey, systemInstruction, normalizedTools, toolConfig }`. Editing your system prompt, tools, or model automatically invalidates and creates a fresh cache.
- **Zero-Duplicate Concurrency Control:** In-flight `Promise` deduplication ensures parallel requests hitting at the same millisecond trigger only **one** `POST /cachedContents` call.
- **Cold-Start Recovery & `404` Auto-Heal:** Scans paginated `GET /cachedContents` on startup to reuse live caches, extends near-expiry caches via `PATCH ?updateMask=ttl`, and automatically recreates expired caches if Vertex AI returns `404`.
- **Graceful Uncached Fallback:** When **Fallback to Uncached on Error** is enabled (default), requests below a model's minimum cacheable token threshold (or unsupported models) complete normally uncached instead of breaking your workflow.
- **Full Gemini 3 & Tool-Calling Compatibility:**
  - Bidirectional tool name sanitization (`^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$`).
  - Zod & JSON Schema → Vertex OpenAPI Schema conversion (omitting `parameters` on 0-argument tools).
  - Preserves `thoughtSignature` across parallel `functionCall` turns (stored in both `additional_kwargs` and a short-TTL backup map).
  - Excludes internal `thought: true` reasoning parts from final `AIMessage.content`.
  - Exposes `promptTokenCount`, `cachedContentTokenCount`, `candidatesTokenCount`, and `totalTokenCount` in `response_metadata` and `llmOutput.tokenUsage`.

---

## What Gets Cached vs. What Stays Dynamic

The node separates static instructions/schemas from live conversation data automatically:

| AI Agent Component | Cached in Vertex `cachedContents`? | Sent Fresh on `:generateContent`? |
| --- | --- | --- |
| **System Message** (`systemInstruction`) | **Yes** | No (referenced via `cachedContent`) |
| **Attached Tools & Schemas** (`tools`, `toolConfig`) | **Yes** | No (referenced via `cachedContent`) |
| **User Prompt** (`HumanMessage`) | No | **Yes** |
| **Chat Memory / History & Tool Outputs** | No | **Yes** |

> **Best Practice:** Keep static rules, catalogs, and instructions in **AI Agent → System Message**, and keep per-request variables (user messages, `{{ $now }}`, order IDs, webhook payloads) in **Prompt (User Message)**.

---

## Caching Modes Explained

| Mode | Behavior | Storage Cost Outside Window | Best For |
| --- | --- | --- | --- |
| **`Off (Uncached / Implicit Only)`** | Standard uncached `:generateContent` calls; Google implicit caching still applies when eligible. | `$0` | Testing or low-token prompts |
| **`Always (24/7 Explicit Cache)`** | Auto-creates, reuses, and extends explicit caches (`PATCH ?updateMask=ttl`) while traffic is active. Idle caches expire naturally at `Cache TTL`. | `$0` once idle past TTL | Always-on production agents |
| **`Scheduled Window`** | Explicit caching only inside your configured IANA timezone, active days (`Mon`–`Sun`), and `Start Time` → `End Time` (supports 12h AM/PM, 24h `HH:MM`, and overnight wrap-around like `10:00 PM` → `06:00 AM`). | `$0` outside window | Business-hours or scheduled traffic |
| **`One-Time (Until Date & Time)`** | Explicit caching until a specific date and 12-hour AM/PM time (`End Date`, `End Hour`, `End Minute`, `AM / PM`), capping cache TTL to the cutoff and stopping permanently afterward. | `$0` after cutoff | Time-boxed campaigns, blasts, or tests |

---

## Installation

### Option 1: Via n8n UI (Community Nodes)

1. Open your n8n instance → **Settings** → **Community Nodes**.
2. Click **Install a community node**.
3. Enter:
   ```text
   n8n-nodes-google-vertex-context-cache
   ```
4. Accept the acknowledgment and click **Install**.

### Option 2: Self-Hosted / Docker (`npm`)

```bash
npm install n8n-nodes-google-vertex-context-cache
```

Then restart your n8n instance.

---

## Google Cloud Setup & IAM Permissions

1. In [Google Cloud Console](https://console.cloud.google.com/), enable the **Vertex AI API** (`aiplatform.googleapis.com`).
2. Create (or use an existing) **Service Account** under **IAM & Admin → Service Accounts** and download its JSON key file.
3. Grant the Service Account:
   - **`roles/aiplatform.user`** (*Vertex AI User*) — required to create/list/extend caches and call `:generateContent`.
   - **`roles/browser`** or **`roles/resourcemanager.projectViewer`** *(optional)* — only needed if you want **Project ID → From List** to auto-list your active GCP projects (otherwise choose **By ID** and paste your Project ID directly).
4. In n8n, open **Google Vertex Chat Model (Auto Cache)** → **Credential to connect with** → **Create New** (**Google Vertex Auto Cache API**):
   - **Service Account Email:** paste `client_email` from your JSON key.
   - **Private Key:** paste `private_key` from your JSON key.
   - Click **Save** — n8n tests OAuth2 JWT authentication automatically (`Connection tested successfully`).

---

## Node Parameters Reference

### Main Parameters
- **Credential:** `Google Vertex Auto Cache API` (`googleVertexAutoCacheApi`)
- **Project ID:** `From List` or `By ID` (`resourceLocator`)
- **Region:** `global` (default) or any regional Vertex AI location (`us-central1`, `europe-west1`, `asia-southeast1`, etc.)
- **Model Name or ID:** Prioritized list of Gemini explicit-cache models (`gemini-3.8-flash`, `gemini-3.7-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite`, `gemini-3.5-flash`, `gemini-3.1-pro-preview`, `gemini-3.1-flash-lite`, `gemini-3-flash-preview`, `gemini-2.5-pro`, `gemini-2.5-flash-lite`, `gemini-2.5-flash`), optional live `v1beta1` text model cross-filtering, plus **`Custom Model ID...`** and expression support.
- **Caching Mode:** `Off`, `Always`, `Scheduled Window`, or `One-Time (Until Date & Time)`.
- **Cache TTL (Seconds):** Lifetime (`min: 60`, `default: 3600`) for newly created or extended caches.
- **Min Remaining TTL (Seconds):** Threshold (`min: 0`, `default: 300`) below which active caches auto-extend via `PATCH`. Set to **`0`** if you never want a cache's TTL refreshed.
- **Timezone / Schedule / One-Time Fields:**
  - `Timezone`: Searchable IANA timezone dropdown (`UTC`, `Asia/Dhaka`, `Asia/Kolkata`, `America/New_York`, `Europe/London`, etc., plus `Custom IANA Timezone...`).
  - `Start Time` / `End Time` & `Active Days` (for `Scheduled Window`).
  - `End Date (YYYY-MM-DD)`, `End Hour (1–12)`, `End Minute (0–59)`, `AM / PM` (for `One-Time`).

### Options (`Add Option`)
- **Temperature**, **Maximum Output Tokens**, **Top P**, **Top K**, **Stop Sequences**, **Safety Settings**
- **Thinking Level (Gemini 3+):** `MINIMAL`, `LOW`, `MEDIUM`, `HIGH` (omitted when unset)
- **Cache Label:** Custom prefix for GCP Console `displayName` (total length capped at 128 chars including `[<fingerprint>]`)
- **Cache Version Key:** Custom string included in the SHA-256 fingerprint to force cache rotation without editing your prompt
- **Fallback to Uncached on Error:** (`default: true`) Gracefully completes uncached if cache creation/lookup fails

---

## Verifying Cache Hits on Google Cloud

When using **Region = `global`**, the regional tables in Vertex AI Studio's Console UI may not display `global` caches. You can verify live caches directly in **Google Cloud Shell (`>_`)**:

```bash
curl -s -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  "https://aiplatform.googleapis.com/v1/projects/YOUR_PROJECT_ID/locations/global/cachedContents"
```

*(For regional endpoints, replace `aiplatform.googleapis.com` and `global` with `{region}-aiplatform.googleapis.com` and `{region}`.)*

To delete all test caches in `global` immediately:

```bash
TOKEN=$(gcloud auth print-access-token)
for name in $(curl -s -H "Authorization: Bearer $TOKEN" \
  "https://aiplatform.googleapis.com/v1/projects/YOUR_PROJECT_ID/locations/global/cachedContents" \
  | grep -o '"name": *"[^"]*"' | cut -d'"' -f4); do
  curl -s -X DELETE -H "Authorization: Bearer $TOKEN" "https://aiplatform.googleapis.com/v1/$name"
done
```

---

## Architecture & Security

- **Zero Runtime Dependencies:** Uses Node.js built-in `crypto` (RS256 JWT + SHA-256), `fetch`, and `Intl.DateTimeFormat`.
- **Cloud-Strict Credential Isolation:** Uses a package-scoped credential (`googleVertexAutoCacheApi`) rather than reading built-in `googleApi` credentials, satisfying `@n8n/node-cli` `"strict": true` rules.
- **Runtime `@langchain/core` Resolution:** Resolves `@langchain/core` from n8n's runtime module graph (`peerDependencies` free of duplicate copies) so `instanceof BaseChatModel` / `isBaseChatModel` checks inside n8n's `AI Agent` always succeed.
- **Vertex AI Endpoints:**
  - `global` → `https://aiplatform.googleapis.com/v1/projects/{projectId}/locations/global`
  - Regional → `https://{region}-aiplatform.googleapis.com/v1/projects/{projectId}/locations/{region}`

---

## Troubleshooting & Best Practices

- **No cache created / falls back to uncached:**
  Vertex AI enforces a minimum token count per model for explicit caching (for example, 1,024–4,096+ tokens depending on the Gemini model). If your **System Message + Tools** is smaller than the threshold, `Fallback to Uncached on Error` logs a warning and completes the call uncached.
- **Multiple caches created for the same workflow:**
  Check that your **AI Agent → System Message** does not contain dynamic expressions (such as `{{ $now }}` or `{{ $json.userId }}`). Any change to the System Message changes the SHA-256 fingerprint and creates a new cache. Put dynamic data in **Prompt (User Message)**.
- **Cache expires before `Cache Active Until`:**
  `Cache TTL (Seconds)` controls how long each individual cache lives on Google's servers, while `Cache Active Until` controls when n8n stops creating new caches. To keep a single cache alive across a 4-hour window without recreating, set `Cache TTL (Seconds)` to `14400` (or enable `Min Remaining TTL` > `0` to auto-extend).
- **Gemini 3 HTTP `400` on tool calls:**
  Ensure conversation history retains `AIMessage` tool-call turns intact; this node preserves `thoughtSignature` across turns in both `additional_kwargs` and a short-TTL backup store.

---

## Local Development & Testing

```bash
# Install dev/peer dependencies
npm install

# Type-check
npx tsc --noEmit

# Build compiled CommonJS output & static assets to dist/
npm run build

# Run strict n8n community node ESLint checks
npm run lint

# Run all Vitest unit tests (11 test files)
npm test
```

To test locally with Docker:

```bash
docker run -it --rm --name n8n-local-test -p 5678:5678 \
  -e N8N_CUSTOM_EXTENSIONS="/home/node/.n8n/custom" \
  -v "$HOME/.n8n-node-cli:/home/node/.n8n" \
  -v "$(pwd)/dist:/home/node/.n8n/custom/n8n-nodes-google-vertex-context-cache/dist" \
  -v "$(pwd)/package.json:/home/node/.n8n/custom/n8n-nodes-google-vertex-context-cache/package.json" \
  docker.n8n.io/n8nio/n8n:latest
```

---

## License

[MIT](LICENSE)