# n8n-nodes-google-vertex-context-cache

Drop-in community **Google Vertex Chat Model (Auto Cache)** sub-node (`AiLanguageModel`) for n8n with automatic, user-configurable **Vertex AI Explicit Context Caching**, scheduled caching windows, and full **AI Agent** tool calling (including Gemini 3 `thoughtSignature` preservation).

## Features

- **Drop-in `AiLanguageModel` sub-node:** Works with n8n's `AI Agent` (v3+), large static system prompts, parallel tool calling, `Structured Output Parser`, fallback model slots, and multimodal base64 inputs.
- **Zero runtime dependencies:** Uses Node.js built-in `crypto` (RS256 Service Account JWT), `fetch`, and `Intl.DateTimeFormat`.
- **Three caching modes:**
  - `off` — Normal uncached Vertex AI `:generateContent` calls (Google implicit caching still applies when eligible).
  - `always` — Automatically creates, reuses, and extends explicit caches 24/7.
  - `scheduled` — Explicit caching only inside your configured timezone, active days, and `HH:MM` window (supports overnight wrap-around such as `22:00` → `06:00`), with uncached calls outside (`$0` storage).
- **Auto-invalidation & self-healing:** Fingerprints `{ projectId, region, modelName, cacheVersionKey, systemInstruction, tools, toolConfig }` with SHA-256, deduplicates concurrent cache creations, extends near-expiry caches (`PATCH ?updateMask=ttl`), auto-heals `404` expired caches, and optionally falls back to uncached calls.
- **Full Gemini 3 tool-calling support:** Sanitizes tool names with bidirectional restoration, omits `parameters` for 0-argument tools, excludes `thought: true` reasoning parts from final text, and round-trips `thoughtSignature` tokens on parallel `functionCall` turns.

## Prerequisites & GCP IAM Permissions

1. Enable **Vertex AI API** (`aiplatform.googleapis.com`) in your Google Cloud project.
2. Create an n8n **Google Service Account** (`googleApi`) credential containing the service account email and private key.
3. Grant the service account **`roles/aiplatform.user`** (Vertex AI User) on the project.
4. *(Optional)* Grant **`roles/browser`** or **`roles/resourcemanager.projectViewer`** if you want the **From List** Project ID dropdown to list active projects; otherwise choose **By ID** and enter your Project ID directly.

## Caching Modes Compared

| Mode | Explicit Cache Created? | Storage Cost Outside Window | Best For |
| --- | --- | --- | --- |
| `off` | No | `$0` | Standard traffic or testing |
| `always` | Yes, 24/7 | Always active | Continuous high-volume agents |
| `scheduled` | Only inside window | `$0` outside window | Business-hours or scheduled workloads |

## Verifying Cache Hits

Inspect `response_metadata.usageMetadata` or `llmOutput.tokenUsage` in your n8n execution output:
- `promptTokenCount`: Total input tokens
- `cachedContentTokenCount`: Tokens served from the explicit context cache

## Troubleshooting

- **Minimum token requirement:** Vertex AI rejects explicit caches below a model's minimum token threshold. With **Fallback to Uncached on Error** enabled (default), the call automatically proceeds uncached and logs a warning.
- **`global` vs regional endpoints:** `global` uses `https://aiplatform.googleapis.com/v1/...` (without a `global-` prefix), while regional locations use `https://{region}-aiplatform.googleapis.com/v1/...`.
- **Gemini 3 `400` on tool calls:** Ensure you do not strip `AIMessage` history mid-turn; this node preserves `thoughtSignature` in both `additional_kwargs` and a short-TTL backup map.

## Local Development

```bash
npm install
npm run build
npm run lint
npm test
npm run dev