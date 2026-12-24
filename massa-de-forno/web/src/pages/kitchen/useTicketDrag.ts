import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { KitchenItemStatus } from "../../api/types";
import { STAGES, type KitchenTicket } from "./tickets";

/** No toque, segurar este tempo pega a comanda; menos que isso é rolar a tela. */
const HOLD_MS = 280;
/** Distância (px) para o mouse começar a arrastar, e que no toque ainda conta como parado. */
const SLOP = 8;
/**
 * As áreas do celular só valem depois de o dedo parar nelas este tempo: elas ficam no caminho de
 * quem rola a tela. As colunas (tablet e computador) valem na hora: ir até elas é um gesto de lado.
 */
const DWELL_MS = 160;

export interface TicketDrag {
  key: string;
  from: KitchenItemStatus;
  /** Etapa embaixo do dedo/cursor, se der para soltar ali. */
  over: KitchenItemStatus | null;
  /**
   * Celular: ponta da tela onde aparecem as áreas de soltar, sempre a oposta à do dedo. Se
   * abrissem embaixo dele, uma tremida e soltar avançaria a comanda sem querer.
   */
  zones: "top" | "bottom";
}

const rank = (s: string) => STAGES.findIndex((x) => x.status === s);

/** Só para a frente, como os botões: a cozinha não desfaz etapa. */
export const canDrop = (from: KitchenItemStatus, to: KitchenItemStatus) => rank(to) > rank(from);

/**
 * Etapa no ponto (x, y): primeiro as áreas de soltar do celular (`data-drop-zone`), depois as
 * colunas (`data-drop-col`), que valem do título até o fim da tela, mesmo vazias. Acima delas e
 * na barra do topo é "fora".
 */
function stageAt(x: number, y: number): { stage: KitchenItemStatus; zone: boolean } | null {
  if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return null;
  const inside = (el: HTMLElement, toBottom: boolean) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && x >= r.left && x <= r.right && y >= r.top && (toBottom || y <= r.bottom);
  };
  const find = (css: string, toBottom: boolean) => [...document.querySelectorAll<HTMLElement>(css)].find((el) => inside(el, toBottom));
  const zone = find("[data-drop-zone]", false);
  if (zone) return { stage: zone.dataset.dropZone as KitchenItemStatus, zone: true };
  if (document.elementFromPoint(x, y)?.closest(".topbar")) return null;
  const col = find("[data-drop-col]", true);
  return col ? { stage: col.dataset.dropCol as KitchenItemStatus, zone: false } : null;
}

/**
 * Segurar a comanda e soltar em outra etapa, com o mouse ou o toque. Usa pointer events porque o
 * arrastar nativo do navegador não funciona no toque. Os botões da comanda continuam valendo.
 */
export function useTicketDrag(onDrop: (ticket: KitchenTicket, to: KitchenItemStatus) => void) {
  const [drag, setDrag] = useState<TicketDrag | null>(null);
  const end = useRef<(() => void) | null>(null);
  const holding = useRef(false);
  // A tela atualiza a cada 5 s: soltar usa sempre a função do último render.
  const drop = useRef(onDrop);
  drop.current = onDrop;

  useEffect(() => {
    // Com a comanda na mão, o dedo não rola a tela. Fica registrado desde o começo porque o
    // Safari do iPhone ignora um touchmove registrado no meio do toque.
    const lock = (e: TouchEvent) => {
      if (holding.current && e.cancelable) e.preventDefault();
    };
    window.addEventListener("touchmove", lock, { passive: false });
    return () => {
      window.removeEventListener("touchmove", lock);
      end.current?.();
    };
  }, []);

  const start = (ticket: KitchenTicket, e: ReactPointerEvent<HTMLElement>) => {
    if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest("button")) return;
    end.current?.();
    const card = e.currentTarget;
    const touch = e.pointerType !== "mouse";
    const { pointerId, clientX: x0, clientY: y0 } = e;
    let [x, y] = [x0, y0];
    let ghost: HTMLElement | null = null;
    let aim: KitchenItemStatus | null = null; // embaixo do dedo agora
    let over: KitchenItemStatus | null = null; // onde solta (destacada na tela)
    let dwell = 0;
    let [restX, restY] = [x0, y0]; // de onde conta o "dedo parado"
    const zones = y0 > window.innerHeight / 2 ? "top" : "bottom";

    const place = () => {
      if (!ghost) return;
      ghost.style.transform = `translate(${x - x0}px, ${y - y0}px) rotate(2deg)`;
      const at = stageAt(x, y);
      const next = at && canDrop(ticket.stage, at.stage) ? at.stage : null;
      const wait = touch && next !== null && at!.zone;
      if (next === aim) {
        // Já destacada, ou o dedo ainda não saiu do lugar: segue como está.
        if (!wait || next === over || Math.hypot(x - restX, y - restY) <= SLOP) return;
      }
      aim = next;
      [restX, restY] = [x, y];
      window.clearTimeout(dwell);
      settle(wait ? null : next);
      if (wait) dwell = window.setTimeout(() => settle(next), DWELL_MS);
    };
    const settle = (stage: KitchenItemStatus | null) => {
      if (stage === over) return;
      over = stage;
      setDrag({ key: ticket.key, from: ticket.stage, over, zones });
    };
    const begin = () => {
      // Quem segue o cursor é uma cópia: a comanda continua na coluna, e a atualização da tela
      // no meio do arrasto não atrapalha.
      const r = card.getBoundingClientRect();
      ghost = card.cloneNode(true) as HTMLElement;
      ghost.classList.add("kds-ghost");
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      Object.assign(ghost.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px` });
      document.body.append(ghost);
      document.body.classList.add("kds-dragging");
      holding.current = true;
      if (touch) navigator.vibrate?.(15);
      setDrag({ key: ticket.key, from: ticket.stage, over: null, zones });
      place();
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      // O botão do mouse foi solto fora da janela: o "soltar" não chegou aqui.
      if (!touch && ev.buttons === 0) return finish();
      [x, y] = [ev.clientX, ev.clientY];
      if (!ghost) {
        if (Math.hypot(x - x0, y - y0) <= SLOP) return;
        if (touch) return finish(); // mexeu antes do tempo: está rolando a tela
        begin();
      }
      place();
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const to = over;
      finish();
      if (to) drop.current(ticket, to);
    };
    const cancel = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) finish();
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") finish();
    };
    // Segurar o dedo abre o menu do navegador, que cancelaria o arrasto.
    const menu = (ev: Event) => {
      if (touch) ev.preventDefault();
    };
    const timer = touch ? window.setTimeout(begin, HOLD_MS) : 0;

    const finish = () => {
      window.clearTimeout(timer);
      window.clearTimeout(dwell);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key);
      window.removeEventListener("contextmenu", menu);
      window.removeEventListener("blur", finish);
      if (ghost) {
        ghost.remove();
        document.body.classList.remove("kds-dragging");
        setDrag(null);
      }
      holding.current = false;
      end.current = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key);
    window.addEventListener("contextmenu", menu);
    window.addEventListener("blur", finish);
    end.current = finish;
  };

  return { drag, start };
}
