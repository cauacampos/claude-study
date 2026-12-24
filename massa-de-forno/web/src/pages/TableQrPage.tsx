import { useCallback, useEffect, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import { Link } from "react-router-dom";
import { Copy, Printer, QrCode, RefreshCw, ShoppingCart } from "lucide-react";
import { api } from "../api/client";
import type { TableQrCode } from "../api/types";
import { Modal } from "../components/Modal";

/** Tela de pedir da mesa (o código secreto identifica a mesa). */
const pathFor = (token: string) => `/mesa/${token}`;
/** Link que o QR code abre. */
const linkFor = (token: string) => `${window.location.origin}${pathFor(token)}`;

/**
 * QR codes das mesas para imprimir (dono/gerente): o cliente aponta a câmera e pede.
 * `viewSwitch` é o seletor Salão/QR codes: fica no cabeçalho, do mesmo tamanho que no Salão.
 */
export function TableQrPage({ viewSwitch }: { viewSwitch: ReactNode }) {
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
      const fresh = await api<TableQrCode>(`/tables/${c.tableId}/qr-code`, { method: "POST" });
      // O código novo já vem na resposta: o cartão nunca fica com o QR e o link que pararam de funcionar.
      setCodes((all) => all?.map((x) => (x.tableId === fresh.tableId ? fresh : x)) ?? null);
      setConfirm(null);
      setNotice(`Mesa ${c.number}: código novo. Imprima o QR de novo; o antigo parou de funcionar.`);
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
        <div className="tables-page__tools">
          {viewSwitch}
          <button type="button" className="btn btn--small" onClick={() => window.print()} disabled={!codes?.length}>
            <Printer size={16} aria-hidden /> Imprimir
          </button>
        </div>
      </header>
      <p className="muted qr-page__intro">
        Cole um em cada mesa. O cliente aponta a câmera, vê o cardápio e faz o pedido; ele aparece no PDV para o
        garçom confirmar.
      </p>
      <p className="muted qr-page__intro">
        <strong>Pedir por esta mesa</strong> abre essa mesma tela aqui, para a equipe anotar o pedido.{" "}
        <strong>Não entregue este aparelho ao cliente</strong>: ele está com o seu login aberto.
      </p>
      {local && (
        <p className="alert qr-page__intro">
          Você está usando o sistema em <strong>{window.location.host}</strong>: esse endereço só abre neste computador.
          Para os celulares dos clientes, abra o sistema pelo endereço da rede (ou o do site) antes de imprimir.
          Enquanto isso, use <strong>Pedir por esta mesa</strong>.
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
              {c.status === "reservada" && <span className="chip chip--warn">Reservada: abra no Salão</span>}
              <div className="qr-card__actions">
                {/* Mesmo endereço do QR, para pedir por este aparelho quando o celular não abre.
                    Inativa e reservada (sem conta aberta) não recebem pedido pelo QR. */}
                {(c.status === "livre" || c.status === "ocupada") && (
                  <Link
                    to={pathFor(c.qrToken)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn--small btn--primary qr-card__order"
                    aria-label={`Pedir por esta mesa: mesa ${c.number} (abre em outra aba)`}
                  >
                    <ShoppingCart size={14} aria-hidden /> Pedir por esta mesa
                  </Link>
                )}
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
