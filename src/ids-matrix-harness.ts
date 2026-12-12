/**
 * Dev-only harness: load every public IFC × IDS combo through That Open and report
 * whether Validate completes without throwing (with our safety patch applied).
 *
 * Open: http://localhost:3000/ids-matrix.html
 */
import * as THREE from "three";
import * as OBC from "@thatopen/components";
import { ensureThatOpenIdsSafetyPatch } from "./utils/patchThatOpenIdsSafety";

type ComboResult = {
  ifc: string;
  ids: string;
  ok: boolean;
  crashed: boolean;
  passRate: number | null;
  total: number;
  passed: number;
  failed: number;
  specCount: number;
  engineErrors: string[];
  error: string | null;
  ms: number;
};

const IFCS = [
  { label: "Testi_Silta.ifc (IFC2X3)", url: "/destia-test/Testi_Silta.ifc" },
  { label: "Testi_Silta_ifc4.ifc (IFC4)", url: "/destia-test/Testi_Silta_ifc4.ifc" },
  {
    label: "demo-bridge-so201-hameenlinna.ifc",
    url: "/assets/IFC%20example/demo-bridge-so201-hameenlinna.ifc",
  },
];

const IDSS = [
  {
    label: "Destia Master 1.1.3",
    url: "/destia-test/Destia-Inframalli-IDS-Master_Destia.ids",
  },
  {
    label: "Destia-internal 1.2.1",
    url: "/assets/IFC%20example/Destia-internal_v1.0.ids",
  },
  {
    label: "Vayla-internal 1.2.1",
    url: "/assets/IFC%20example/Vayla-internal_v1.0.ids",
  },
  {
    label: "RAVA3x5 v1_0",
    url: "/assets/IFC%20example/RAVA3x5_asetuksen_liite1_tarkastus_v1_0.ids",
  },
];

const statusEl = document.getElementById("status")!;
const outEl = document.getElementById("out")!;

function setStatus(msg: string) {
  statusEl.textContent = msg;
  console.log("[ids-matrix]", msg);
}

function clearIdsList(officialIds: OBC.IDSSpecifications) {
  for (const key of [...officialIds.list.keys()]) {
    officialIds.list.delete(key);
  }
}

async function disposeAllModels(fragments: OBC.FragmentsManager) {
  const ids = [...fragments.list.keys()];
  for (const id of ids) {
    try {
      fragments.list.delete(id);
    } catch (e) {
      console.warn("[ids-matrix] dispose model failed", id, e);
    }
  }
}

async function runCombo(
  components: OBC.Components,
  ifcLoader: OBC.IfcLoader,
  fragments: OBC.FragmentsManager,
  ifc: (typeof IFCS)[number],
  ids: (typeof IDSS)[number]
): Promise<ComboResult> {
  const started = performance.now();
  const result: ComboResult = {
    ifc: ifc.label,
    ids: ids.label,
    ok: false,
    crashed: false,
    passRate: null,
    total: 0,
    passed: 0,
    failed: 0,
    specCount: 0,
    engineErrors: [],
    error: null,
    ms: 0,
  };

  try {
    ensureThatOpenIdsSafetyPatch();
    await disposeAllModels(fragments);

    setStatus(`Loading IFC: ${ifc.label}`);
    const ifcRes = await fetch(ifc.url);
    if (!ifcRes.ok) throw new Error(`IFC fetch ${ifcRes.status}: ${ifc.url}`);
    const bytes = new Uint8Array(await ifcRes.arrayBuffer());
    const modelName = ifc.label.replace(/[^\w.-]+/g, "_").slice(0, 48);
    await ifcLoader.load(bytes, false, modelName);

    // Wait until fragments list has the model
    let modelId: string | null = null;
    for (let i = 0; i < 100; i++) {
      const entries = [...fragments.list.entries()];
      if (entries.length > 0) {
        modelId = entries[entries.length - 1][0];
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!modelId) throw new Error("IFC loaded but FragmentsManager.list is empty");
    if (!fragments.initialized) throw new Error("Fragments worker not initialized");

    setStatus(`Loading IDS: ${ids.label}`);
    const idsRes = await fetch(ids.url);
    if (!idsRes.ok) throw new Error(`IDS fetch ${idsRes.status}: ${ids.url}`);
    const xml = await idsRes.text();

    const officialIds = components.get(OBC.IDSSpecifications);
    clearIdsList(officialIds);
    await officialIds.load(xml);
    result.specCount = officialIds.list.size;
    if (result.specCount === 0) throw new Error("IDS parsed with 0 specifications");

    const modelIdsRegex = [
      new RegExp(String(modelId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"),
    ];

    const merged = new Map<string, Map<number, { pass: boolean }>>();
    const engineErrors: string[] = [];

    setStatus(`Validating ${ifc.label} × ${ids.label} (${result.specCount} specs)…`);
    for (const [, spec] of officialIds.list) {
      try {
        const specResult = await spec.test(modelIdsRegex);
        for (const [mid, items] of specResult) {
          if (!merged.has(mid)) merged.set(mid, new Map());
          const map = merged.get(mid)!;
          for (const [localId, r] of items) {
            const cur = map.get(localId);
            map.set(localId, { pass: (cur?.pass !== false) && r.pass });
          }
        }
      } catch (specError) {
        const msg = specError instanceof Error ? specError.message : String(specError);
        engineErrors.push(`${spec.name}: ${msg}`);
        console.error(`[ids-matrix] spec error ${spec.name}`, specError);
      }
    }

    result.engineErrors = engineErrors;

    const { pass, fail } = officialIds.getModelIdMap(merged as never);
    const totalPass = Object.values(pass).reduce((s, set) => s + (set?.size ?? 0), 0);
    const totalFail = Object.values(fail).reduce((s, set) => s + (set?.size ?? 0), 0);
    const total = totalPass + totalFail;
    result.total = total;
    result.passed = totalPass;
    result.failed = totalFail;
    result.passRate = total > 0 ? Math.round((totalPass / total) * 100) : 0;
    result.ok = true;
    result.crashed = false;
  } catch (error) {
    result.ok = false;
    result.crashed = true;
    result.error = error instanceof Error ? error.message : String(error);
    console.error("[ids-matrix] combo crashed", ifc.label, ids.label, error);
  } finally {
    result.ms = Math.round(performance.now() - started);
    try {
      await disposeAllModels(fragments);
    } catch {
      /* ignore */
    }
  }

  return result;
}

async function main() {
  const results: ComboResult[] = [];
  (window as unknown as { __IDS_MATRIX_RESULT__?: unknown }).__IDS_MATRIX_RESULT__ = {
    status: "running",
    results,
  };

  const components = new OBC.Components();
  const worlds = components.get(OBC.Worlds);
  const world = worlds.create<OBC.SimpleScene, OBC.SimpleCamera, OBC.SimpleRenderer>();

  world.scene = new OBC.SimpleScene(components);
  world.scene.setup();
  world.scene.three.background = new THREE.Color(0x111111);

  const container = document.createElement("div");
  container.style.cssText = "width:1px;height:1px;position:fixed;left:-10px;top:-10px;overflow:hidden;";
  document.body.appendChild(container);
  world.renderer = new OBC.SimpleRenderer(components, container);
  world.camera = new OBC.SimpleCamera(components);

  components.init();

  const fragments = components.get(OBC.FragmentsManager);
  fragments.init("/fragments-worker/worker.mjs");

  const ifcLoader = components.get(OBC.IfcLoader);
  await ifcLoader.setup({
    autoSetWasm: false,
    wasm: { absolute: true, path: "https://unpkg.com/web-ifc@0.0.71/" },
    webIfc: {
      COORDINATE_TO_ORIGIN: true,
      USE_FAST_BOOLS: false,
    },
  });

  ensureThatOpenIdsSafetyPatch();

  for (const ifc of IFCS) {
    for (const ids of IDSS) {
      const combo = await runCombo(components, ifcLoader, fragments, ifc, ids);
      results.push(combo);
      outEl.textContent = JSON.stringify({ status: "running", results }, null, 2);
      (window as unknown as { __IDS_MATRIX_RESULT__?: unknown }).__IDS_MATRIX_RESULT__ = {
        status: "running",
        results: [...results],
      };
    }
  }

  const crashed = results.filter((r) => r.crashed);
  const summary = {
    status: crashed.length === 0 ? "ok" : "failed",
    totalCombos: results.length,
    crashedCount: crashed.length,
    allOk: crashed.length === 0 && results.every((r) => r.ok),
    results,
  };

  (window as unknown as { __IDS_MATRIX_RESULT__?: unknown }).__IDS_MATRIX_RESULT__ = summary;
  outEl.textContent = JSON.stringify(summary, null, 2);
  setStatus(
    summary.allOk
      ? `DONE OK — ${summary.totalCombos} combos, 0 crashes`
      : `DONE WITH FAILURES — ${summary.crashedCount}/${summary.totalCombos} crashed`
  );
}

main().catch((e) => {
  console.error(e);
  setStatus(`Harness fatal: ${e instanceof Error ? e.message : String(e)}`);
  (window as unknown as { __IDS_MATRIX_RESULT__?: unknown }).__IDS_MATRIX_RESULT__ = {
    status: "fatal",
    error: e instanceof Error ? e.message : String(e),
  };
});
