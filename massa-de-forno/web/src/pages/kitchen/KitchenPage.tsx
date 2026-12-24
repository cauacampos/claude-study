import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Bell, BellOff, Bike, ChefHat, Clock, MessageSquareText, RefreshCw, ShoppingBag, UtensilsCrossed } from "lucide-react";
import { ApiError, api } from "../../api/client";
import type { KitchenEntry, KitchenItemStatus } from "../../api/types";
import { useNow, usePolling } from "../../lib/usePolling";
import {
  STAGES,
  actionFor,
  groupTickets,
  lateness,
  minutesSince,
  sectorLabel,
  stagesBetween,
  ticketTitle,
  type KitchenTicket,
} from "./tickets";
import { canDrop, useTicketDrag } from "./useTicketDrag";

const SECTOR_KEY = "mdf.cozinha.setor";
const SOUND_KEY = "mdf.cozinha.som";

const loadQueue = () => api<KitchenEntry[]>("/kitchen/queue", { query: { includeReady: "true" } });

/** Toca um "plim" curto (precisa de um toque na tela antes: regra dos navegadores). */
function beep(ctx: AudioContext) {
  if (ctx.state !== "running") void ctx.resume();
  const t = ctx.currentTime;
  for (const [i, freq] of [880, 1320].entries()) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t + i * 0.18);
    gain.gain.exponentialRampToValueAtTime(0.25, t + i * 0.18 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.3);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t + i * 0.18);
    osc.stop(t + i * 0.18 + 0.32);
  }
}

/** Tela da cozinha (KDS): comandas enviadas, do preparo até o garçom levar. */
export function KitchenPage() {
  const { data, error, updatedAt, refresh } = usePolling(loadQueue, 5_000);
  const now = useNow(10_000);
  const [sector, setSector] = useState<string>(() => localStorage.getItem(SECTOR_KEY) ?? "");
  const [tab, setTab] = useState<KitchenItemStatus>("na_fila");
  const [busy, setBusy] = useState<Set<number>>(new Set());
  /** Itens soltos em outra etapa: já aparecem nela enquanto a API confirma. */
  const [moved, setMoved] = useState<Map<number, KitchenItemStatus>>(new Map());
  const [actionError, setActionError] = useState<string | null>(null);
  const [sound, setSound] = useState(() => localStorage.getItem(SOUND_KEY) === "1");
  const audio = useRef<AudioContext | null>(null);
  const soundBtn = useRef<HTMLButtonElement>(null);
  const seen = useRef<Set<string> | null>(null);

  const sectors = useMemo(() => {
    const all = new Set((data ?? []).map((e) => e.sector));
    if (sector) all.add(sector);
    return [...all].sort();
  }, [data, sector]);

  // Como está na API: é o que decide o aviso sonoro.
  const current = useMemo(() => groupTickets((data ?? []).filter((e) => !sector || e.sector === sector), data ?? []), [data, sector]);
  // O que a tela mostra: com o que acabou de ser solto já na etapa nova.
  const tickets = useMemo(() => {
    if (!moved.size) return current;
    const at = new Date().toISOString();
    const all = (data ?? []).map((e) => {
      const status = moved.get(e.itemId);
      return status && status !== e.status ? { ...e, status, statusSince: at } : e;
    });
    return groupTickets(all.filter((e) => !sector || e.sector === sector), all);
  }, [current, data, sector, moved]);
  const byStage = (s: KitchenItemStatus) => tickets.filter((t) => t.stage === s);

  // Comanda nova na fila: toca o aviso (não na primeira carga da tela).
  useEffect(() => {
    if (!data) return;
    const keys = new Set(current.map((t) => t.key));
    const before = seen.current;
    seen.current = keys;
    if (!before || !sound || !audio.current) return;
    if (current.some((t) => t.stage === "na_fila" && !before.has(t.key))) beep(audio.current);
  }, [data, current, sound]);

  const chooseSector = (s: string) => {
    setSector(s);
    seen.current = null; // trocar de setor não é comanda nova
    if (s) localStorage.setItem(SECTOR_KEY, s);
    else localStorage.removeItem(SECTOR_KEY);
  };

  const toggleSound = () => {
    // Som ligado mas travado pelo navegador: o toque no botão só destrava, não desliga.
    if (sound && soundBlocked) {
      audio.current ??= new AudioContext();
      const ctx = audio.current;
      void ctx.resume().then(() => setSoundBlocked(ctx.state !== "running"));
      return;
    }
    const on = !sound;
    setSound(on);
    localStorage.setItem(SOUND_KEY, on ? "1" : "0");
    if (on) {
      audio.current ??= new AudioContext();
      const ctx = audio.current;
      void ctx.resume().then(() => setSoundBlocked(ctx.state !== "running"));
      beep(ctx); // confirma que o som está funcionando
    }
  };

  // Som salvo como ligado: o navegador só deixa tocar depois de um toque/clique/tecla na tela.
  // Fica ouvindo até o áudio estar de fato rodando (o tablet pode suspender de novo).
  const [soundBlocked, setSoundBlocked] = useState(false);
  useEffect(() => {
    if (!sound) {
      setSoundBlocked(false);
      return;
    }
    const check = () => setSoundBlocked(audio.current?.state !== "running");
    const unlock = (e: Event) => {
      // O toque no próprio botão de som é tratado pelo toggleSound (senão ele desligaria o som).
      if (soundBtn.current?.contains(e.target as Node)) return;
      if (audio.current?.state === "running") return;
      audio.current ??= new AudioContext();
      void audio.current.resume().then(check);
    };
    check();
    const events = ["pointerup", "touchend", "keydown", "click"] as const;
    for (const ev of events) window.addEventListener(ev, unlock);
    const id = setInterval(check, 5_000);
    return () => {
      for (const ev of events) window.removeEventListener(ev, unlock);
      clearInterval(id);
    };
  }, [sound]);

  // Sair da tela fecha o áudio (cada AudioContext aberto pesa no navegador).
  useEffect(
    () => () => {
      void audio.current?.close();
      audio.current = null;
    },
    [],
  );

  // Aviso de erro some sozinho depois de um tempo.
  useEffect(() => {
    if (!actionError) return;
    const id = setTimeout(() => setActionError(null), 8_000);
    return () => clearTimeout(id);
  }, [actionError]);

  /**
   * Avança itens uma etapa (ou até a etapa `to`), um por vez (cada passo é uma chamada). Um item
   * que falha não impede os outros; no fim, avisa quais não avançaram.
   */
  const advance = async (items: KitchenEntry[], to?: KitchenItemStatus) => {
    setActionError(null);
    setBusy((b) => new Set([...b, ...items.map((i) => i.itemId)]));
    const changed: string[] = [];
    const failed: string[] = [];
    let lastError = "";
    try {
      for (const i of items) {
        try {
          for (const from of to ? stagesBetween(i.status, to) : [i.status]) {
            await api(`/orders/${i.orderId}/items/${i.itemId}/advance`, { method: "POST", body: { from } });
          }
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) changed.push(i.productName);
          else {
            failed.push(i.productName);
            lastError = e instanceof Error ? e.message : "erro";
            // Sem sessão ou sem rede: não adianta tentar os outros agora.
            if (e instanceof ApiError && (e.status === 401 || e.status === 0)) {
              failed.push(...items.slice(items.indexOf(i) + 1).map((x) => x.productName));
              break;
            }
          }
        }
      }
      const msgs: string[] = [];
      if (changed.length) msgs.push(`Já tinha mudado em outro aparelho: ${changed.join(", ")}.`);
      if (failed.length) msgs.push(`Não avançou (${lastError}): ${failed.join(", ")}. Tente de novo.`);
      if (msgs.length) setActionError(msgs.join(" ") + " A tela foi atualizada.");
    } finally {
      await refresh();
      setBusy((b) => {
        const next = new Set(b);
        for (const i of items) next.delete(i.itemId);
        return next;
      });
    }
  };

  /** Comanda solta em outra etapa: leva junto o que ainda está atrás dela (o mesmo que os botões). */
  const moveTo = async (t: KitchenTicket, to: KitchenItemStatus) => {
    const items = t.items.filter((i) => canDrop(i.status, to));
    if (!items.length || items.some((i) => busy.has(i.itemId))) return;
    setMoved((m) => new Map([...m, ...items.map((i) => [i.itemId, to] as const)]));
    await advance(items, to);
    setMoved((m) => {
      const next = new Map(m);
      for (const i of items) next.delete(i.itemId);
      return next;
    });
  };
  const { drag, start } = useTicketDrag((t, to) => void moveTo(t, to));

  return (
    <div className="page kds" data-tab={tab}>
      <header className="page__head">
        <h1>
          <ChefHat size={26} aria-hidden /> Cozinha
        </h1>
        <div className="kds__tools">
          {updatedAt && (
            <span className="kds__updated" aria-live="off">
              <RefreshCw size={14} aria-hidden /> {updatedAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
            </span>
          )}
          <button ref={soundBtn} type="button" className="btn btn--small" aria-pressed={sound} onClick={toggleSound}>
            {sound ? <Bell size={16} aria-hidden /> : <BellOff size={16} aria-hidden />}
            {sound ? (soundBlocked ? "Toque para ativar o som" : "Som ligado") : "Ligar som"}
          </button>
        </div>
      </header>

      {sectors.length > 1 || sector ? (
        <div className="chips-scroll" role="group" aria-label="Setor">
          <button type="button" className="cat-tab" aria-pressed={!sector} onClick={() => chooseSector("")}>
            Todos
          </button>
          {sectors.map((s) => (
            <button key={s} type="button" className="cat-tab" aria-pressed={sector === s} onClick={() => chooseSector(s)}>
              {sectorLabel(s)}
            </button>
          ))}
        </div>
      ) : null}

      {error && (
        <div className="alert" role="alert">
          {data ? `Sem conexão com o sistema (${error}). Mostrando a última fila carregada.` : error}
        </div>
      )}
      {actionError && (
        <div className="alert" role="alert">
          {actionError}
        </div>
      )}

      <div className="kds__tabs" role="group" aria-label="Etapa">
        {STAGES.map((s) => (
          <button key={s.status} type="button" className="cat-tab" aria-pressed={tab === s.status} onClick={() => setTab(s.status)}>
            {s.label} <span className="tab__count">{byStage(s.status).length}</span>
          </button>
        ))}
      </div>

      {!data && !error ? (
        <div className="splash" aria-busy="true" />
      ) : (
        <div className="kds__board">
          {STAGES.map((s) => {
            const list = byStage(s.status);
            return (
              <section
                key={s.status}
                className={`kds__col kds__col--${s.status} ${drag && canDrop(drag.from, s.status) ? "kds__col--target" : ""} ${drag?.over === s.status ? "is-over" : ""}`}
                aria-label={s.label}
                data-drop-col={s.status}
              >
                <h2 className="kds__col-title">
                  {s.label} <span className="tab__count">{list.length}</span>
                </h2>
                {list.length === 0 ? (
                  <p className="empty empty--small">
                    {s.status === "na_fila" ? "Nenhuma comanda esperando." : s.status === "em_preparo" ? "Nada no fogo agora." : "Nada esperando o garçom."}
                  </p>
                ) : (
                  list.map((t) => (
                    <TicketCard key={t.key} ticket={t} now={now} busy={busy} dragging={drag?.key === t.key} onAdvance={advance} onGrab={start} />
                  ))
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Celular e tablet mostram uma etapa por vez: com a comanda na mão, as outras viram áreas de soltar. */}
      {drag && (
        <div className={`kds-drop kds-drop--${drag.zones}`} aria-hidden>
          {STAGES.filter((s) => canDrop(drag.from, s.status)).map((s) => (
            <span key={s.status} data-drop-zone={s.status} className={`kds-drop__zone ${drag.over === s.status ? "is-over" : ""}`}>
              {s.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function TicketCard({
  ticket: t,
  now,
  busy,
  dragging,
  onAdvance,
  onGrab,
}: {
  ticket: KitchenTicket;
  now: Date;
  busy: Set<number>;
  dragging: boolean;
  onAdvance: (items: KitchenEntry[]) => Promise<void>;
  onGrab: (ticket: KitchenTicket, e: ReactPointerEvent<HTMLElement>) => void;
}) {
  const late = lateness(t, now);
  const TypeIcon = t.orderType === "mesa" ? UtensilsCrossed : t.orderType === "balcao" ? ShoppingBag : Bike;
  const stageItems = t.items.filter((i) => i.status === t.stage);
  const mixed = t.items.some((i) => i.status !== t.stage);
  const anyBusy = t.items.some((i) => busy.has(i.itemId));
  // "Prontos" é a última coluna: dali o garçom leva, pelo botão "Entregue".
  const grab = t.stage !== "pronto" && !anyBusy;
  const minutes = minutesSince(t.stage === "pronto" ? t.stageSince : t.sentAt, now);

  return (
    <article
      className={`card kds-ticket kds-ticket--${late} ${grab ? "kds-ticket--grab" : ""} ${dragging ? "is-dragging" : ""}`}
      onPointerDown={grab ? (e) => onGrab(t, e) : undefined}
    >
      <header className="kds-ticket__head">
        <div>
          <h3>
            <TypeIcon size={18} aria-hidden /> {ticketTitle(t)}
          </h3>
          <p className="kds-ticket__meta">
            Pedido #{t.orderId}
            {t.sendBatch && t.sendBatch > 1 ? ` · envio ${t.sendBatch}` : ""}
            {t.partial ? " · parte do pedido" : ""}
          </p>
        </div>
        <span className={`kds-ticket__timer kds-ticket__timer--${late}`} title={t.stage === "pronto" ? "Esperando o garçom" : "Desde o envio"}>
          <Clock size={14} aria-hidden /> {minutes} min
        </span>
      </header>

      {t.orderNotes && (
        <p className="kds-ticket__notes">
          <MessageSquareText size={14} aria-hidden /> {t.orderNotes}
        </p>
      )}

      <ul className="kds-ticket__items">
        {t.items.map((i) => (
          <li key={i.itemId} className={`kds-item kds-item--${i.status}`}>
            <span className="kds-item__qty">{i.quantity}×</span>
            <div className="kds-item__body">
              <strong>{i.productName}</strong>
              {i.comboName && <small>do {i.comboName}</small>}
              {i.notes && <span className="kds-item__notes">{i.notes}</span>}
            </div>
            {mixed && (
              <button
                type="button"
                className="btn btn--small kds-item__btn"
                disabled={busy.has(i.itemId)}
                aria-label={`${actionFor(i.status)}: ${i.productName}`}
                onClick={() => void onAdvance([i])}
              >
                {actionFor(i.status)}
              </button>
            )}
          </li>
        ))}
      </ul>

      <button
        type="button"
        className={`btn ${t.stage === "pronto" ? "" : "btn--primary"} kds-ticket__action`}
        disabled={anyBusy}
        aria-label={`${actionFor(t.stage)}: ${ticketTitle(t)}, pedido ${t.orderId}`}
        onClick={() => void onAdvance(stageItems)}
      >
        {actionFor(t.stage)}
        {mixed ? ` (${stageItems.length})` : t.items.length > 1 ? " tudo" : ""}
      </button>
    </article>
  );
}
