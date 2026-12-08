/**
 * Run the extractor over a directory of PDFs and write one prediction per document plus a
 * run.json (docs/extractor-contract.md, "Batch runs").
 *
 *   npm run extract -- --in ../data/synth/seed-42 [--out ../data/runs/<run-id>] [--limit 20]
 *                      [--provider gemini|local|local-text] [--concurrency 4] [--model gemini-x]
 *                      [--only synth-000003,synth-000007] [--force]
 *                      [--ocr-dir ../data/ocr/<engine>/seed-42]
 *                      [--ocr-url http://127.0.0.1:8765 --ocr-engine rapidocr --checkboxes]
 *
 * The provider defaults to EXTRACTOR_PROVIDER, else gemini. The local model answers one
 * request at a time, so its concurrency defaults to 1, with local-text too. The local model's
 * boxes come from the page's OCR where it finds the value: [--no-ocr-boxes] keeps the model's
 * own, [--ocr-boxes] applies the OCR to Gemini too. Experiments with the local model: [--dpi 200] renders the
 * pages at another resolution, [--grounding] locates the values again in a second pass per
 * page. LOCAL_LLM_MAX_TOKENS raises the local model's reply cap, for documents with more tests
 * than the default leaves room for. All are recorded under `options` in run.json.
 *
 * `local-text` is the text pipeline: an OCR reads the pages and the local model gets only its
 * text. The OCR is Tesseract, in-process, unless [--ocr-dir] names a directory of
 * `<id>.ocr.json` files written by `intake-ocr run`, one per PDF, or [--ocr-url] an OCR server
 * (`intake-ocr serve`), which reads each PDF as the product would, where the models run
 * (OCR_URL, OCR_ENGINE, OCR_CHECKBOXES and OCR_TOKEN give the same). The engine is recorded
 * as `options.ocr_engine`.
 *
 * Reads only the PDFs: golden files are never opened here.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  extract,
  INPUT_MODE_OF,
  promptVersionOf,
  PROVIDERS,
  resolveModel,
  resolveProvider,
  type Provider,
  type RawReply,
} from "@/lib/extractor";

import { loadDotEnv } from "./env";
import {
  DEFAULT_LOCAL_MAX_TOKENS,
  LOCAL_REASONING_EFFORT,
  LOCAL_SAMPLING,
  resolveLocalMaxTokens,
} from "@/lib/extractor/local";
import { validateOcrDocument, type OcrDocument } from "@/lib/extractor/ocr-text";
import {
  DEFAULT_OCR_ENGINE,
  ocrServerHealth,
  resolveOcrServer,
  type OcrServer,
} from "@/lib/extractor/ocr-client";
import { sha256Hex } from "@/lib/extractor/pdf";
import type { Prediction } from "@/lib/schema/prediction";

interface RunDocument {
  id: string;
  prediction: string;
  ok: boolean;
  latency_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  warnings: number;
}

interface RunManifest {
  run_id: string;
  source: string;
  model: string;
  prompt_version: string;
  input_mode: string;
  /** Local-model experiments, when any was used. */
  options?: {
    dpi?: number;
    grounding?: boolean;
    ocr_boxes?: boolean;
    /** The local model's reply cap, when not the default (LOCAL_LLM_MAX_TOKENS). */
    max_tokens?: number;
    /** local-text: the OCR engine, the directory its files came from, and whether checkboxes were read. */
    ocr_engine?: string;
    ocr_dir?: string;
    ocr_url?: string;
    checkboxes?: boolean;
  };
  temperature: number;
  /** Local providers: the rest of the sampling and the reasoning level sent with every request. */
  sampling?: Record<string, number>;
  reasoning_effort?: string;
  started_at: string;
  finished_at: string | null;
  documents: RunDocument[];
  totals: {
    documents: number;
    failed: number;
    input_tokens: number;
    output_tokens: number;
    latency_ms: number;
  };
}

function timestamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

async function writeJson(file: string, doc: unknown): Promise<void> {
  await fs.writeFile(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
}

function toRunDocument(p: Prediction, predictionFile: string): RunDocument {
  return {
    id: p.id,
    prediction: predictionFile,
    ok: p.extractor.error === null,
    latency_ms: p.extractor.latency_ms,
    input_tokens: p.extractor.usage.input_tokens,
    output_tokens: p.extractor.usage.output_tokens,
    warnings: p.warnings.length,
  };
}

function totals(docs: RunDocument[]): RunManifest["totals"] {
  return {
    documents: docs.length,
    failed: docs.filter((d) => !d.ok).length,
    input_tokens: docs.reduce((s, d) => s + (d.input_tokens ?? 0), 0),
    output_tokens: docs.reduce((s, d) => s + (d.output_tokens ?? 0), 0),
    latency_ms: docs.reduce((s, d) => s + d.latency_ms, 0),
  };
}

async function main(): Promise<number> {
  await loadDotEnv(path.resolve(process.cwd(), ".env.local"));

  const { values } = parseArgs({
    options: {
      in: { type: "string" },
      out: { type: "string" },
      limit: { type: "string" },
      provider: { type: "string" },
      dpi: { type: "string" },
      grounding: { type: "boolean", default: false },
      "ocr-boxes": { type: "boolean", default: false },
      "no-ocr-boxes": { type: "boolean", default: false },
      concurrency: { type: "string" },
      model: { type: "string" },
      only: { type: "string" },
      force: { type: "boolean", default: false },
      "ocr-dir": { type: "string" },
      "ocr-url": { type: "string" },
      "ocr-engine": { type: "string" },
      checkboxes: { type: "boolean", default: false },
    },
  });
  if (!values.in) {
    console.error(
      "usage: npm run extract -- --in <dir of PDFs> [--out <dir>] [--limit N] [--provider gemini|local|local-text] [--concurrency N] [--model id] [--only id,id] [--force] [--ocr-dir <dir> | --ocr-url <url> [--ocr-engine e] [--checkboxes]]",
    );
    return 1;
  }
  if (values.provider !== undefined && !(PROVIDERS as readonly string[]).includes(values.provider)) {
    console.error(`unknown provider "${values.provider}": use ${PROVIDERS.join(" or ")}`);
    return 1;
  }
  const provider = (values.provider as Provider | undefined) ?? resolveProvider();
  if (provider === "gemini" && !process.env.GEMINI_API_KEY) {
    console.error("GEMINI_API_KEY is not set (put it in web/.env.local)");
    return 1;
  }

  const model = values.model ?? resolveModel(provider);
  const inputMode = INPUT_MODE_OF[provider];
  const promptVersion = promptVersionOf(provider);
  const inDir = path.resolve(values.in);
  // Local model ids have a publisher prefix ("qwen/..."), which cannot go in a directory name.
  const runId = `${timestamp(new Date())}-${model.replaceAll("/", "-")}-p${promptVersion}`;
  const outDir = path.resolve(values.out ?? path.join(process.cwd(), "..", "data", "runs", runId));
  const dpi = values.dpi ? Number.parseInt(values.dpi, 10) : undefined;
  const grounding = values.grounding ?? false;
  if ((dpi !== undefined || grounding) && provider !== "local") {
    console.error("--dpi and --grounding apply to the local provider only");
    return 1;
  }
  if (dpi !== undefined && !(dpi >= 50 && dpi <= 400)) {
    console.error("--dpi must be between 50 and 400");
    return 1;
  }
  if (values["ocr-boxes"] && values["no-ocr-boxes"]) {
    console.error("--ocr-boxes and --no-ocr-boxes contradict each other");
    return 1;
  }
  const textPipeline = provider === "local-text";
  if (textPipeline && (values["ocr-boxes"] || values["no-ocr-boxes"])) {
    console.error("--ocr-boxes and --no-ocr-boxes do not apply to local-text, whose boxes are always the OCR's");
    return 1;
  }
  if (values["ocr-dir"] !== undefined && !textPipeline) {
    console.error("--ocr-dir applies to the local-text provider only");
    return 1;
  }
  const ocrDir = values["ocr-dir"] !== undefined ? path.resolve(values["ocr-dir"]) : null;
  if ((values["ocr-url"] !== undefined || values["ocr-engine"] !== undefined || values.checkboxes) && !textPipeline) {
    console.error("--ocr-url, --ocr-engine and --checkboxes apply to the local-text provider only");
    return 1;
  }
  if (ocrDir !== null && (values["ocr-url"] !== undefined || values["ocr-engine"] !== undefined || values.checkboxes)) {
    console.error("--ocr-dir reads files already made: --ocr-url, --ocr-engine and --checkboxes do not apply");
    return 1;
  }
  const envServer = resolveOcrServer();
  const ocrServer: OcrServer | null =
    !textPipeline || ocrDir !== null
      ? null
      : values["ocr-url"] !== undefined
        ? {
            url: values["ocr-url"],
            engine: values["ocr-engine"] ?? DEFAULT_OCR_ENGINE,
            checkboxes: values.checkboxes ?? false,
            token: process.env.OCR_TOKEN?.trim() || undefined,
          }
        : envServer;
  if (ocrServer !== null) {
    try {
      const health = await ocrServerHealth(ocrServer);
      if (!health.engines.includes(ocrServer.engine)) {
        console.error(`the OCR server serves ${health.engines.join(", ")}, not ${ocrServer.engine}`);
        return 1;
      }
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }
  const ocrBoxes = values["ocr-boxes"] || (provider === "local" && !values["no-ocr-boxes"]);
  const defaultConcurrency = provider === "gemini" ? "4" : "1";
  const concurrency = Math.max(1, Number.parseInt(values.concurrency ?? defaultConcurrency, 10) || 1);
  const limit = values.limit ? Number.parseInt(values.limit, 10) : undefined;
  // Read before the first call: a wrong value would otherwise fail every document.
  let maxTokens: number | undefined;
  if (provider !== "gemini") {
    try {
      maxTokens = resolveLocalMaxTokens();
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }
  const raisedCap = maxTokens !== undefined && maxTokens !== DEFAULT_LOCAL_MAX_TOKENS ? maxTokens : undefined;
  const only = values.only ? new Set(values.only.split(",").map((s) => s.trim()).filter(Boolean)) : null;

  let pdfs = (await fs.readdir(inDir)).filter((f) => f.toLowerCase().endsWith(".pdf")).sort();
  if (only) pdfs = pdfs.filter((f) => only.has(f.replace(/\.pdf$/i, "")));
  if (limit !== undefined) pdfs = pdfs.slice(0, limit);
  if (pdfs.length === 0) {
    console.error(`no PDFs to process in ${inDir}`);
    return 1;
  }

  // Every OCR file is read and checked before the first model call: a run must not stop
  // halfway, or mix engines.
  const ocrFiles = new Map<string, OcrDocument>();
  if (ocrDir !== null) {
    for (const file of pdfs) {
      const id = file.replace(/\.pdf$/i, "");
      const ocrFile = path.join(ocrDir, `${id}.ocr.json`);
      const doc = await readJson<OcrDocument>(ocrFile);
      if (doc === null) {
        console.error(`no OCR for ${id}: ${ocrFile} is missing or not JSON`);
        return 1;
      }
      const errors = validateOcrDocument(doc);
      if (errors.length > 0) {
        console.error(`${ocrFile} does not match schema/ocr.schema.json: ${errors.slice(0, 3).join("; ")}`);
        return 1;
      }
      if (doc.sha256 !== sha256Hex(new Uint8Array(await fs.readFile(path.join(inDir, file))))) {
        console.error(`${ocrFile} is the OCR of another PDF than ${file} (sha256 differs)`);
        return 1;
      }
      ocrFiles.set(id, doc);
    }
    const engines = new Set([...ocrFiles.values()].map((d) => `${d.engine}${d.checkboxes ? " +checkboxes" : ""}`));
    if (engines.size > 1) {
      console.error(`the OCR files of ${ocrDir} mix engines: ${[...engines].join(", ")}`);
      return 1;
    }
  }
  const firstOcr = ocrFiles.values().next().value;
  const repoRoot = path.resolve(process.cwd(), "..");
  const options =
    dpi !== undefined || grounding || ocrBoxes || textPipeline || raisedCap !== undefined
      ? {
          ...(dpi !== undefined && { dpi }),
          ...(grounding && { grounding }),
          ...(ocrBoxes && { ocr_boxes: true }),
          ...(raisedCap !== undefined && { max_tokens: raisedCap }),
          ...(textPipeline && { ocr_engine: firstOcr?.engine ?? ocrServer?.engine ?? "tesseract" }),
          ...(ocrDir !== null && { ocr_dir: path.relative(repoRoot, ocrDir).split(path.sep).join("/") }),
          ...(ocrServer !== null && { ocr_url: ocrServer.url }),
          ...(textPipeline && { checkboxes: firstOcr?.checkboxes ?? ocrServer?.checkboxes ?? false }),
        }
      : undefined;

  await fs.mkdir(outDir, { recursive: true });
  const manifestFile = path.join(outDir, "run.json");
  const previous = await readJson<RunManifest>(manifestFile);
  const manifest: RunManifest = previous ?? {
    run_id: path.basename(outDir),
    source: path.relative(path.resolve(process.cwd(), ".."), inDir).split(path.sep).join("/"),
    model,
    prompt_version: promptVersion,
    input_mode: inputMode,
    ...(options && { options }),
    temperature: 0,
    ...(provider !== "gemini" && { sampling: { ...LOCAL_SAMPLING }, reasoning_effort: LOCAL_REASONING_EFFORT }),
    started_at: new Date().toISOString(),
    finished_at: null,
    documents: [],
    totals: totals([]),
  };
  // A cap cuts only the replies that reach it: raised on a resumed run, it changes only the
  // documents that failed by reaching it, and the run records the cap now in force.
  if (previous && raisedCap !== undefined) manifest.options = { ...manifest.options, max_tokens: raisedCap };
  const documents = new Map(manifest.documents.map((d) => [d.id, d]));

  const flush = async () => {
    manifest.documents = [...documents.values()].sort((a, b) => a.id.localeCompare(b.id));
    manifest.totals = totals(manifest.documents);
    await writeJson(manifestFile, manifest);
  };

  console.log(`run ${manifest.run_id}: ${pdfs.length} PDF(s) from ${inDir}`);
  console.log(
    `${provider} model ${model}, prompt v${promptVersion}, ${inputMode}, concurrency ${concurrency}` +
      (maxTokens !== undefined ? `, max tokens ${maxTokens}` : "") +
      (options ? `, options ${JSON.stringify(options)}` : ""),
  );
  console.log(`writing to ${outDir}`);

  let skipped = 0;
  let next = 0;
  const worker = async () => {
    while (next < pdfs.length) {
      const file = pdfs[next++];
      const id = file.replace(/\.pdf$/i, "");
      const predictionFile = `${id}.pred.json`;
      const predictionPath = path.join(outDir, predictionFile);

      if (!values.force) {
        const existing = await readJson<Prediction>(predictionPath);
        if (
          existing &&
          existing.extractor.error === null &&
          existing.extractor.model === model &&
          existing.extractor.prompt_version === promptVersion
        ) {
          skipped += 1;
          documents.set(id, toRunDocument(existing, predictionFile));
          continue;
        }
      }

      const bytes = new Uint8Array(await fs.readFile(path.join(inDir, file)));
      const replies: RawReply[] = [];
      const prediction = await extract(bytes, {
        id,
        file,
        provider,
        model,
        dpi,
        grounding,
        ocrBoxes,
        ocr: ocrFiles.get(id),
        // The runner decided which OCR to use: OCR_URL is not looked at again.
        ocrServer,
        onReply: (r) => replies.push(r),
      });
      await writeJson(predictionPath, prediction);
      await writeJson(path.join(outDir, `${id}.raw.json`), {
        id,
        model,
        prompt_version: promptVersion,
        replies,
      });
      documents.set(id, toRunDocument(prediction, predictionFile));
      await flush();

      const e = prediction.extractor;
      const seconds = (e.latency_ms / 1000).toFixed(1);
      if (e.error) {
        console.log(`  ${id}  FAIL ${e.error.code} after ${e.attempts} attempt(s): ${e.error.message}`);
      } else {
        const tokens = `in=${e.usage.input_tokens ?? "?"} out=${e.usage.output_tokens ?? "?"}`;
        const nulls = Object.values(prediction.fields).filter((f) => f === null).length;
        console.log(
          `  ${id}  ok ${seconds}s ${tokens} tests=${prediction.tests.length} null=${nulls} warn=${prediction.warnings.length}` +
            (e.attempts > 1 ? ` attempts=${e.attempts}` : ""),
        );
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, pdfs.length) }, worker));

  manifest.finished_at = new Date().toISOString();
  await flush();

  const t = manifest.totals;
  console.log("");
  console.log(`${t.documents} prediction(s) in ${outDir}${skipped ? ` (${skipped} reused)` : ""}`);
  console.log(`  failed : ${t.failed}`);
  console.log(`  tokens : in=${t.input_tokens} out=${t.output_tokens}`);
  console.log(`  latency: ${(t.latency_ms / 1000).toFixed(0)}s total`);
  return t.failed > 0 ? 2 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
  },
);
