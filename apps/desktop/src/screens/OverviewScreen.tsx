import { useEffect, useState } from "react";
import { useTreeVersion } from "../clean-session";
import { diskWarned } from "../disk-state";
import { engine, type Candidate, type DepletionForecast, type Disk, type Drive, type QuarantineItem, type ScanPoint, type StartupItem } from "../engine";
import { daysUntilFull, groupTotals } from "../file-kinds";
import { ago, num, size, ltr } from "../format";
import { href, type RouteId } from "../routes";
import type { Session } from "../scan-session";
import { useSettings } from "../settings";

interface Action {
  title: string;
  why: string;
  cta: string;
  to: RouteId;
}

/** The one starting point. Everything on it comes from your real results: nothing is shown as a guess. */
export function OverviewScreen({ session, drives }: { session: Session | null; drives: Drive[] }) {
  const { unit, language } = useSettings();
  const version = useTreeVersion();
  const scanId = session?.phase === "done" ? session.id : null;
  const [temp, setTemp] = useState<Candidate[]>([]);
  const [old, setOld] = useState<Candidate[]>([]);
  const [quarantine, setQuarantine] = useState<QuarantineItem[]>([]);
  const [points, setPoints] = useState<ScanPoint[]>([]);
  const [topGroup, setTopGroup] = useState<{ name: string; onDisk: number } | null>(null);
  const [disks, setDisks] = useState<Disk[]>([]);
  const [startup, setStartup] = useState<StartupItem[]>([]);
  const [forecast, setForecast] = useState<DepletionForecast | null>(null);

  useEffect(() => {
    let live = true;
    engine.diskHealth().then((l) => live && setDisks(l), () => {});
    engine.startupPrograms().then((l) => live && setStartup(l), () => {});
    engine.predictStorageDepletion().then((f) => live && setForecast(f), () => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    engine.listQuarantine().then(setQuarantine, () => setQuarantine([]));
    if (scanId === null || !session) return;
    let live = true;
    engine.cleanupCandidates(scanId, "temp").then((l) => live && setTemp(l), () => {});
    engine.cleanupCandidates(scanId, "old", 50).then((l) => live && setOld(l), () => {});
    engine.kindsOf(scanId).then((k) => {
      const top = groupTotals(k).filter((g) => g.id !== "other").sort((a, b) => b.onDisk - a.onDisk)[0];
      if (live) setTopGroup(top ? { name: top.name, onDisk: top.onDisk } : null);
    }, () => {});
    engine.savedScans().then(async (saved) => {
      const s = saved.find((x) => x.root.toLowerCase() === session.root.toLowerCase());
      const p = s ? await engine.scanPoints(s.key) : [];
      if (live) setPoints(p);
    }, () => {});
    return () => {
      live = false;
    };
  }, [scanId, version, session]);

  if (!session || session.phase !== "done") {
    return (
      <div className="empty">
        <h1 style={{ fontSize: 26 }}>نظرة عامة</h1>
        <p className="quiet">
          {session?.phase === "running" ? "الفحص جارٍ. الملخص يظهر هنا حين ينتهي." : "أهلاً بك في جَرد. نفحص أقراصك ونشرح النتائج، وكل شيء يبقى على جهازك والفحص والتنظيف يعملان بدون إنترنت."}
        </p>
        <div className="actions">
          <a className="btn btn-primary" href={href(session?.phase === "running" ? "scan" : "storage")}>
            {session?.phase === "running" ? "اعرض التقدم" : "ابدأ الفحص"}
          </a>
        </div>
      </div>
    );
  }

  const drive = session.drive;
  const tempTotal = temp.reduce((s, c) => s + c.node.onDisk, 0);
  const oldTotal = old.reduce((s, c) => s + c.node.onDisk, 0);
  const days = drive ? daysUntilFull(points, drive.free) : null;
  const quarantineTotal = quarantine.reduce((s, i) => s + i.onDisk, 0);

  const activeStartup = startup.filter((s) => !s.disabled).length;

  // In order of what you'd lose: your data first, then a full disk, then what only costs time.
  const worst = (d: Disk) => (d.health === "Unhealthy" ? 0 : 1);
  const actions: Action[] = disks.filter(diskWarned).sort((a, b) => worst(a) - worst(b)).map((d) => ({
    title: `خذ نسخة احتياطية من ${ltr(d.name)}`,
    why: d.health === "Unhealthy" ? "ويندوز يبلّغ إن القرص متضرر. انسخ بياناتك قبل أي شي تاني." : "ويندوز يبلّغ عن تحذير على هذا القرص. انسخ بياناتك قريباً.",
    cta: "تفاصيل القرص",
    to: "health",
  }));
  // Every drive, not just the scanned one: the last scan may have been a single folder.
  for (const d of drives.filter((x) => x.ready && x.total > 0 && (x.total - x.free) / x.total >= 0.9)) {
    actions.push({
      title: `قرص ${d.root.replace(/\\$/, "")} شبه ممتلئ`,
      why: `المتاح ${size(d.free, unit)} فقط من ${size(d.total, unit)}. ويندوز يبطأ لما تقل المساحة.`,
      cta: "فتح التنظيف",
      to: "cleanup",
    });
  }
  if (session.done?.partial) {
    actions.push({ title: "النتيجة الأخيرة ناقصة", why: "الفحص لم يكتمل، فالأرقام أقل من الحقيقة. أعد الفحص لتصير كاملة.", cta: "فتح التخزين", to: "storage" });
  }
  if (tempTotal >= 100_000_000) {
    actions.push({ title: "ملفات مؤقتة وكاش", why: `تأخذ ${size(tempTotal, unit)} ويُعاد إنشاؤها عند الحاجة.`, cta: "مراجعة", to: "cleanup" });
  }
  if (activeStartup >= 5) {
    actions.push({ title: `${activeStartup} برامج تشتغل مع بداية ويندوز`, why: "كل واحد منها يأخر الإقلاع شوي، وممكن تفتحها بس لما تحتاجها.", cta: "مراجعة البرامج", to: "health" });
  }
  if (oldTotal >= 100_000_000) {
    actions.push({ title: "ملفات كبيرة لم تتغير منذ سنة", why: `${num(old.length)} ملف بمجموع ${size(oldTotal, unit)}. راجعها قبل أي قرار.`, cta: "مراجعة", to: "cleanup" });
  }
  if (forecast?.status === "critical_burn" && forecast.estimatedDaysRemaining) {
    actions.unshift({
      title: `⚠️ استهلاك حرج: المساحة ستنفد خلال ${forecast.estimatedDaysRemaining} يوماً`,
      why: language === "en" ? forecast.recommendationEn : forecast.recommendationAr,
      cta: "خطة الطوارئ",
      to: "cleanup",
    });
  }

  const cards: { label: string; value: string; note: string; to: RouteId }[] = [
    {
      label: "تنبؤ الذكاء الاصطناعي ⚡",
      value:
        forecast && forecast.estimatedDaysRemaining !== null
          ? `يمتلئ خلال ${forecast.estimatedDaysRemaining} يوماً`
          : forecast?.status === "freeing_space"
            ? "المساحة الحرة تتزايد"
            : days === null
              ? "مستقر وآمن"
              : `يمتلئ خلال ${Math.max(1, Math.round(days / 30))} شهر تقريباً`,
      note:
        forecast && forecast.estimatedDaysRemaining !== null
          ? `الاستهلاك: +${forecast.burnVelocityMbPerDay.toFixed(1)} MB/يوم (حتى ${forecast.exhaustionDateIso})`
          : forecast?.status === "freeing_space"
            ? `تحرير بمعدل +${Math.abs(forecast.burnVelocityMbPerDay).toFixed(1)} MB/يوم`
            : days === null
              ? "استهلاك المساحة مستقر ومنتظم"
              : `حسب النمو بين ${num(points.length)} فحوص`,
      to: "compare",
    },
    { label: "الحجر المؤقت", value: quarantine.length ? size(quarantineTotal, unit) : "فارغ", note: quarantine.length ? `${num(quarantine.length)} عنصر قابل للاسترجاع` : "اللي تنقله يبقى 30 يوماً", to: "history" },
    { label: "أكبر نوع ملفات", value: topGroup ? `${topGroup.name}: ${size(topGroup.onDisk, unit)}` : "—", note: `من آخر فحص لـ ${ltr(session.root)}`, to: "storage" },
  ];

  return (
    <>
      <header className="page-head">
        <div className="title">
          <h1>نظرة عامة</h1>
          <p className="muted small">
            آخر فحص {ago(session.finishedAt ?? Date.now())} · <span className="path">{session.root}</span>. كل النتائج محفوظة على جهازك فقط.
          </p>
        </div>
        <a className="btn" href={href("whyslow")}>ليش جهازي بطيء؟</a>
        <a className="btn btn-primary" href={href("storage")}>افتح التخزين</a>
      </header>

      <section className="card" aria-labelledby="top">
        <h2 id="top" className="card-title">الإجراءات المقترحة</h2>
        {actions.length === 0 ? (
          <div className="card-body"><p className="quiet">ما في شي عاجل بنتيجة هذا الفحص.</p></div>
        ) : (
          actions.slice(0, 3).map((a, i) => (
            <div key={`${a.title}-${i}`} className="line-item action-row">
              <span className="num accent-text" style={{ fontSize: 22, width: 24 }}>{i + 1}</span>
              <span className="grow"><strong style={{ fontWeight: 700 }}>{a.title}</strong><br /><span className="muted">{a.why}</span></span>
              <a className="btn" href={href(a.to)}>{a.cta}</a>
            </div>
          ))
        )}
      </section>

      <div className="stats">
        {cards.map((c) => (
          <a key={c.label} className="card overview-card" href={href(c.to)}>
            <span className="muted">{c.label}</span>
            <strong style={{ fontSize: 20, fontWeight: 700 }}>{c.value}</strong>
            <span className="muted small">{c.note}</span>
          </a>
        ))}
      </div>
      {drives.length > 1 && <p className="muted small">يعرض هذا الملخص آخر مجلد أو قرص فحصته. غيّره من شاشة الأقراص.</p>}
    </>
  );
}
