import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { Copy, Printer, QrCode, RefreshCw } from "lucide-react";
import { api } from "../api/client";
import type { TableQrCode } from "../api/types";
import { Modal } from "../components/Modal";

/** Link que o QR code abre (o código secreto identifica a mesa). */
const linkFor = (token: string) => `${window.location.origin}/mesa/${token}`;

/** QR codes das mesas para imprimir (dono/gerente): o cliente aponta a câmera e pede. */
export function TableQrPage() {
  const [codes, setCodes] = useState<TableQrCode[] | null>(null);
  const [images, setImages] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<TableQrCode | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<TableQrCode[]>("/tables/qr-codes")
      .then(setCodes)
      .catch((e) => setError(e instanceof Error ? e.message : "Não foi possível carregar as mesas"));
  }, []);
  useEffect(load, [load]);

  // Desenha os QR codes no navegador (nada sai daqui).
  useEffect(() => {
    let alive = true;
    void Promise.all(
      (codes ?? []).map(async (c) => {
        const url = await QRCode.toDataURL(linkFor(c.qrToken), {
          margin: 1,
          width: 320,
          color: { dark: "#2b1a10", light: "#ffffff" },
        });
        return [c.qrToken, url] as const;
      }),
    ).then((pairs) => alive && setImages(Object.fromEntries(pairs)));
    return () => {
      alive = false;
    };
  }, [codes]);

  async function regenerate(c: TableQrCode) {
    setBusy(true);
    setError(null);
    try {
      await api(`/tables/${c.tableId}/qr-code`, { method: "POST" });
      setConfirm(null);
      setNotice(`Mesa ${c.number}: código novo. Imprima o QR de novo; o antigo parou de funcionar.`);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível trocar o código");
    } finally {
      setBusy(false);
    }
  }

  async function copy(c: TableQrCode) {
    try {
      await navigator.clipboard.writeText(linkFor(c.qrToken));
      setNotice(`Link da mesa ${c.number} copiado.`);
    } catch {
      setNotice(`Link da mesa ${c.number}: ${linkFor(c.qrToken)}`);
    }
  }

  const local = ["localhost", "127.0.0.1"].includes(window.location.hostname);

  return (
    <div className="qr-page">
      <header className="page__head">
        <h1>
          <QrCode size={24} aria-hidden /> QR codes das mesas
        </h1>
        <button type="button" className="btn btn--primary" onClick={() => window.print()} disabled={!codes?.length}>
          <Printer size={18} aria-hidden /> Imprimir
        </button>
      </header>
      <p className="muted qr-page__intro">
        Cole um em cada mesa. O cliente aponta a câmera, vê o cardápio e faz o pedido; ele aparece no PDV para o
        garçom confirmar.
      </p>
      {local && (
        <p className="alert qr-page__intro">
          Você está usando o sistema em <strong>{window.location.host}</strong>: esse endereço só abre neste computador.
          Para os celulares dos clientes, abra o sistema pelo endereço da rede (ou o do site) antes de imprimir.
        </p>
      )}
      {notice && (
        <p className="alert alert--ok qr-page__intro" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="alert qr-page__intro" role="alert">
          {error}
        </p>
      )}

      {!codes ? (
        <div className="qr-grid" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="card skeleton skeleton--product" />
          ))}
        </div>
      ) : codes.length === 0 ? (
        <p className="empty">Nenhuma mesa cadastrada.</p>
      ) : (
        <div className="qr-grid">
          {codes.map((c) => (
            <article key={c.tableId} className={`card qr-card ${c.status === "inativa" ? "qr-card--off" : ""}`}>
              <h2>Mesa {c.number}</h2>
              {images[c.qrToken] ? (
                <img src={images[c.qrToken]} alt={`QR code da mesa ${c.number}`} width={160} height={160} />
              ) : (
                <div className="qr-card__placeholder" aria-hidden />
              )}
              <p className="qr-card__hint">Aponte a câmera para ver o cardápio e pedir</p>
              {c.status === "inativa" && <span className="chip">Mesa inativa: o QR não funciona</span>}
              <div className="qr-card__actions">
                <button type="button" className="btn btn--small" onClick={() => void copy(c)}>
                  <Copy size={14} aria-hidden /> Copiar link
                </button>
                <button type="button" className="btn btn--small btn--ghost" onClick={() => setConfirm(c)}>
                  <RefreshCw size={14} aria-hidden /> Novo código
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {confirm && (
        <Modal title={`Novo código da mesa ${confirm.number}?`} onClose={() => setConfirm(null)}>
          <div className="form">
            <p>
              Use se alguém levou uma foto do QR ou estão chegando pedidos estranhos. O QR impresso hoje{" "}
              <strong>para de funcionar</strong> e você precisa imprimir o novo.
            </p>
            <button type="button" className="btn btn--primary btn--block" disabled={busy} onClick={() => void regenerate(confirm)}>
              {busy ? "Trocando…" : "Trocar o código"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
