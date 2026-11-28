"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTrades } from "@/context/TradesContext";
import { usePlazosFijos } from "@/context/PlazosFijosContext";
import { useCuentas } from "@/context/CuentasContext";
import { useListaPaginada, ControlesListaPaginada } from "@/components/ListaPaginada";
import { FiltroChips } from "@/components/FiltroChips";
import { calcularPnl, fechaISOLocal, plazoFijoVencido } from "@/utils/riskCalculations";
import { inputClasses, labelClasses } from "@/components/formStyles";
import type {
  Divisa,
  Trade,
  TipoActivo,
  SubTipoAccion,
  SubTipoCrypto,
  PlazoFijo,
} from "@/types/trading";

type FiltroDireccion = "todas" | "long" | "short";
const OPCIONES_DIRECCION = [
  { value: "todas", label: "Todas" },
  { value: "long", label: "Long" },
  { value: "short", label: "Short" },
] as const;

type FiltroMoneda = "todas" | "ARS" | "USD";
const OPCIONES_MONEDA = [
  { value: "todas", label: "Todas" },
  { value: "ARS", label: "ARS" },
  { value: "USD", label: "USD" },
] as const;

const formatoUSD = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});
const formatoARS = new Intl.NumberFormat("es-AR", {
  style: "currency",
  currency: "ARS",
  maximumFractionDigits: 2,
});

function formatMonto(valor: number, divisa: Divisa) {
  if (divisa === "ARS") return formatoARS.format(valor);
  if (divisa === "USDT") return `${valor >= 0 ? "+" : ""}${valor.toFixed(2)} USDT`;
  return formatoUSD.format(valor);
}

const formatoCantidad = new Intl.NumberFormat("es-AR", {
  maximumFractionDigits: 6,
});

function formatCantidad(valor: number) {
  return formatoCantidad.format(valor);
}

const MENSAJE_FECHA_INVALIDA =
  "La fecha de salida no puede ser anterior a la de entrada.";

/**
 * Rechazos de las RPC que indican que la pantalla quedó desactualizada: la
 * acción ya se había hecho (desde otra pestaña o dispositivo).
 */
const MENSAJES_YA_RESUELTO = {
  OPERACION_YA_CERRADA:
    "Esta operación ya había sido cerrada. Este intento no modificó sus saldos.",
  PLAZO_YA_LIQUIDADO:
    "Este plazo fijo ya había sido liquidado. Este intento no modificó sus saldos.",
};

function mensajeYaResuelto(error: unknown): string | null {
  const msg = error instanceof Error ? error.message : "";
  const codigo = Object.keys(MENSAJES_YA_RESUELTO).find((c) => msg.includes(c));
  return codigo
    ? MENSAJES_YA_RESUELTO[codigo as keyof typeof MENSAJES_YA_RESUELTO]
    : null;
}

function CerrarOperacionModal({
  trade,
  onClose,
  onYaResuelto,
}: {
  trade: Trade;
  onClose: () => void;
  onYaResuelto: (mensaje: string) => void;
}) {
  const { closeTradePartial, recargar } = useTrades();
  const { refrescar } = useCuentas();
  const permiteCierreParcial = trade.tipoActivo === "acciones";
  const [precioSalida, setPrecioSalida] = useState("");
  const [fechaSalida, setFechaSalida] = useState(fechaISOLocal());
  const [cantidadACerrar, setCantidadACerrar] = useState(String(trade.cantidad));
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const precioSalidaNum = parseFloat(precioSalida);
  const cantidadNum = permiteCierreParcial
    ? parseFloat(cantidadACerrar)
    : trade.cantidad;
  // El cierre parcial (acciones/CEDEARs) se opera en unidades enteras. En
  // cripto la cantidad es fija (se cierra la posición entera) y puede ser
  // fraccionaria, así que no se le aplica el chequeo de entero.
  const cantidadValida = permiteCierreParcial
    ? !isNaN(cantidadNum) &&
      Number.isInteger(cantidadNum) &&
      cantidadNum > 0 &&
      cantidadNum <= trade.cantidad
    : !isNaN(cantidadNum) && cantidadNum > 0;
  const pnl =
    !isNaN(precioSalidaNum) && precioSalidaNum > 0 && cantidadValida
      ? calcularPnl(trade.tipoOperacion, trade.precioEntrada, precioSalidaNum, cantidadNum)
      : null;

  async function handleConfirmar() {
    if (
      isNaN(precioSalidaNum) ||
      precioSalidaNum <= 0 ||
      !fechaSalida ||
      !cantidadValida ||
      pnl === null
    ) {
      setError("Complete precio, fecha y cantidad de salida.");
      return;
    }
    if (fechaSalida > fechaISOLocal()) {
      setError("La fecha no puede ser futura.");
      return;
    }
    if (fechaSalida < trade.fechaEntrada) {
      setError(MENSAJE_FECHA_INVALIDA);
      return;
    }
    setGuardando(true);
    setError(null);
    try {
      await closeTradePartial(trade, {
        fechaSalida,
        precioSalida: precioSalidaNum,
        resultadoPnl: pnl,
        cantidadCerrada: cantidadNum,
      });
      await refrescar();
      onClose();
    } catch (e) {
      const yaResuelto = mensajeYaResuelto(e);
      if (yaResuelto) {
        // El aviso lo muestra la página: al recargar, la tabla (y con ella este
        // diálogo) se desmonta.
        onYaResuelto(yaResuelto);
        onClose();
        await Promise.all([recargar(), refrescar()]);
        return;
      }
      const msg = e instanceof Error ? e.message : "Error al cerrar la operación";
      setError(
        msg.includes("FECHA_FUTURA")
          ? "La fecha no puede ser futura."
          : msg.includes("FECHA_INVALIDA")
            ? MENSAJE_FECHA_INVALIDA
            : msg
      );
      setGuardando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-sm rounded-xl border border-border bg-surface p-6">
        <h2 className="mb-1 text-sm font-semibold text-foreground">
          Cerrar operación · {trade.activo}
        </h2>
        <p className="mb-4 text-xs text-foreground-muted">
          {trade.tipoOperacion === "long" ? "Long" : "Short"} · Entrada{" "}
          {trade.precioEntrada} · Cantidad {formatCantidad(trade.cantidad)}
        </p>

        {permiteCierreParcial && (
          <div className="mb-3">
            <label className="mb-1 block text-xs font-medium text-foreground-muted">
              Cantidad a cerrar (máx. {formatCantidad(trade.cantidad)})
            </label>
            <input
              type="number"
              step={1}
              min={1}
              max={trade.cantidad}
              value={cantidadACerrar}
              onChange={(e) => setCantidadACerrar(e.target.value)}
              onKeyDown={(e) => {
                // Bloquear separadores decimales: solo unidades enteras.
                if (e.key === "." || e.key === "," || e.key === "e") {
                  e.preventDefault();
                }
              }}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none"
            />
            {!cantidadValida && cantidadACerrar !== "" && (
              <p className="mt-1 text-xs text-risk-red">
                Ingrese un número entero entre 1 y{" "}
                {formatCantidad(trade.cantidad)} (sin decimales).
              </p>
            )}
          </div>
        )}

        <div className="mb-3">
          <label className="mb-1 block text-xs font-medium text-foreground-muted">
            Precio de salida
          </label>
          <input
            type="number"
            step="any"
            value={precioSalida}
            onChange={(e) => setPrecioSalida(e.target.value)}
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none"
            autoFocus
          />
        </div>

        <div className="mb-4">
          <label className="mb-1 block text-xs font-medium text-foreground-muted">
            Fecha de salida
          </label>
          <input
            type="date"
            value={fechaSalida}
            min={trade.fechaEntrada}
            max={fechaISOLocal()}
            onChange={(e) => setFechaSalida(e.target.value)}
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none"
          />
        </div>

        <div className="mb-4 flex items-center justify-between rounded-lg border border-border bg-surface-muted px-3 py-2">
          <span className="text-xs text-foreground-muted">P&L resultante</span>
          <span
            className={`text-sm font-semibold ${
              pnl === null
                ? "text-foreground-muted"
                : pnl >= 0
                  ? "text-risk-green"
                  : "text-risk-red"
            }`}
          >
            {pnl === null ? "—" : formatMonto(pnl, trade.divisa)}
          </span>
        </div>

        {error && (
          <p className="mb-3 rounded-md border border-risk-red-border bg-risk-red-bg px-3 py-2 text-xs text-risk-red">
            {error}
          </p>
        )}

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={guardando}
            className="flex-1 rounded-md border border-border px-3 py-2 text-sm font-medium text-foreground-muted hover:bg-surface-muted disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleConfirmar}
            disabled={guardando || pnl === null}
            className="flex-1 rounded-md bg-brand px-3 py-2 text-sm font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50"
          >
            {guardando ? "Guardando..." : "Confirmar cierre"}
          </button>
        </div>
      </div>
    </div>
  );
}

function TablaOperacionesAbiertas({
  tipoActivo,
  subTipoActivo,
  mensajeVacio,
  filtroDireccion = false,
  onYaResuelto,
}: {
  tipoActivo: TipoActivo;
  subTipoActivo?: SubTipoAccion | SubTipoCrypto;
  mensajeVacio: string;
  /** Muestra chips Long/Short (solo aplica a Cripto futuros). */
  filtroDireccion?: boolean;
  onYaResuelto: (mensaje: string) => void;
}) {
  const { trades, loading, error } = useTrades();
  const [tradeACerrar, setTradeACerrar] = useState<Trade | null>(null);
  const [direccion, setDireccion] = useState<FiltroDireccion>("todas");

  const abiertas = trades
    .filter(
      (t) =>
        t.estado === "abierta" &&
        t.tipoActivo === tipoActivo &&
        (subTipoActivo === undefined || t.subTipoActivo === subTipoActivo)
    )
    .sort((a, b) => b.fechaEntrada.localeCompare(a.fechaEntrada));

  const filtradas =
    filtroDireccion && direccion !== "todas"
      ? abiertas.filter((t) => t.tipoOperacion === direccion)
      : abiertas;

  const {
    visibles,
    totalCount,
    mostrarVerMas,
    mostrarMinimizar,
    mostrarPaginador,
    pagina,
    totalPaginas,
    verMas,
    colapsar,
    irAPagina,
  } = useListaPaginada(filtradas, { conMinimizar: true });

  if (error) {
    return (
      <div className="rounded-lg border border-risk-red-border bg-risk-red-bg p-4 text-sm text-risk-red">
        {error}
      </div>
    );
  }

  if (loading) {
    return <p className="text-sm text-foreground-muted">Cargando operaciones...</p>;
  }

  if (abiertas.length === 0) {
    return <p className="text-sm text-foreground-muted">{mensajeVacio}</p>;
  }

  return (
    <>
      {filtroDireccion && (
        <div className="mb-4">
          <FiltroChips
            opciones={OPCIONES_DIRECCION}
            value={direccion}
            onChange={setDireccion}
            ariaLabel="Filtrar por dirección"
          />
        </div>
      )}

      {filtradas.length === 0 ? (
        <p className="text-sm text-foreground-muted">
          No hay posiciones que coincidan con el filtro.
        </p>
      ) : (
        <>
      <div className="flex flex-col gap-3 md:hidden">
        {visibles.map((trade) => (
          <div key={trade.id} className="rounded-xl border border-border bg-surface p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium text-foreground">{trade.activo}</p>
                <p className="text-xs text-foreground-muted">
                  Entrada {trade.precioEntrada}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTradeACerrar(trade)}
                className="shrink-0 rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-surface-muted"
              >
                Cerrar
              </button>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border pt-3 text-xs">
              <p className="text-foreground-muted">
                Divisa <span className="block text-foreground">{trade.divisa}</span>
              </p>
              <p className="text-foreground-muted">
                Tipo{" "}
                <span className="block capitalize text-foreground">
                  {trade.tipoOperacion}
                </span>
              </p>
              <p className="text-foreground-muted">
                Fecha entrada{" "}
                <span className="block text-foreground">{trade.fechaEntrada}</span>
              </p>
              <p className="text-foreground-muted">
                Cantidad{" "}
                <span className="block text-foreground">
                  {formatCantidad(trade.cantidad)}
                </span>
              </p>
              <p className="text-foreground-muted">
                Stop Loss{" "}
                <span className="block text-foreground">
                  {trade.precioStopLoss ?? "—"}
                </span>
              </p>
              <p className="text-foreground-muted">
                Take Profit{" "}
                <span className="block text-foreground">
                  {trade.precioTakeProfit ?? "—"}
                </span>
              </p>
            </div>
          </div>
        ))}
      </div>

      <div className="hidden overflow-x-auto rounded-xl border border-border bg-surface md:block">
        <table className="w-full min-w-[900px] text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-foreground-muted">
              <th className="px-4 py-3 font-medium">Activo</th>
              <th className="px-4 py-3 font-medium">Divisa</th>
              <th className="px-4 py-3 font-medium">Tipo</th>
              <th className="px-4 py-3 font-medium">Fecha entrada</th>
              <th className="px-4 py-3 font-medium">Entrada</th>
              <th className="px-4 py-3 font-medium">Stop Loss</th>
              <th className="px-4 py-3 font-medium">Take Profit</th>
              <th className="px-4 py-3 font-medium">Cantidad</th>
              <th className="px-4 py-3 font-medium"></th>
            </tr>
          </thead>
          <tbody>
            {visibles.map((trade) => (
              <tr key={trade.id} className="border-b border-border last:border-0">
                <td className="px-4 py-3 font-medium text-foreground">
                  {trade.activo}
                </td>
                <td className="px-4 py-3 text-foreground-muted">{trade.divisa}</td>
                <td className="px-4 py-3 capitalize text-foreground-muted">
                  {trade.tipoOperacion}
                </td>
                <td className="px-4 py-3 text-foreground-muted">
                  {trade.fechaEntrada}
                </td>
                <td className="px-4 py-3 text-foreground-muted">
                  {trade.precioEntrada}
                </td>
                <td className="px-4 py-3 text-foreground-muted">
                  {trade.precioStopLoss ?? "—"}
                </td>
                <td className="px-4 py-3 text-foreground-muted">
                  {trade.precioTakeProfit ?? "—"}
                </td>
                <td className="px-4 py-3 text-foreground-muted">
                  {formatCantidad(trade.cantidad)}
                </td>
                <td className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => setTradeACerrar(trade)}
                    className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-surface-muted"
                  >
                    Cerrar
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ControlesListaPaginada
        visiblesCount={visibles.length}
        totalCount={totalCount}
        mostrarVerMas={mostrarVerMas}
        mostrarMinimizar={mostrarMinimizar}
        mostrarPaginador={mostrarPaginador}
        pagina={pagina}
        totalPaginas={totalPaginas}
        verMas={verMas}
        colapsar={colapsar}
        irAPagina={irAPagina}
      />
        </>
      )}

      {tradeACerrar && (
        <CerrarOperacionModal
          trade={tradeACerrar}
          onClose={() => setTradeACerrar(null)}
          onYaResuelto={onYaResuelto}
        />
      )}
    </>
  );
}

function diasRestantes(fechaVencimiento: string): number {
  const hoy = new Date(`${fechaISOLocal()}T00:00:00`);
  const vencimiento = new Date(`${fechaVencimiento}T00:00:00`);
  return Math.round((vencimiento.getTime() - hoy.getTime()) / (1000 * 60 * 60 * 24));
}

/** Badge informativo: no bloquea nada, solo avisa que ya pasó la fecha pactada. */
function BadgeVencido({ fechaVencimiento }: { fechaVencimiento: string }) {
  if (!plazoFijoVencido(fechaVencimiento)) return null;
  return (
    <span className="rounded-full bg-risk-yellow-bg px-2 py-0.5 text-xs font-medium text-risk-yellow">
      Vencido
    </span>
  );
}

/**
 * Modal de confirmación de liquidación (OPS-BUG-04 / OPS-US-04). Flujo A
 * (default): se cumplió el interés pactado, se liquida con el interés
 * proyectado tal cual. Flujo B: el usuario desmarca la casilla y carga la
 * rentabilidad que realmente se acreditó — reemplaza al interés proyectado
 * en la liquidación (ver migración 018, `p_interes_real`).
 */
function LiquidarPlazoFijoModal({
  plazoFijo,
  onClose,
  onYaResuelto,
}: {
  plazoFijo: PlazoFijo;
  onClose: () => void;
  onYaResuelto: (mensaje: string) => void;
}) {
  const { liquidarPlazoFijo, recargar } = usePlazosFijos();
  const { refrescar } = useCuentas();
  const [cumplioLoAcordado, setCumplioLoAcordado] = useState(true);
  const [rentabilidadObtenida, setRentabilidadObtenida] = useState("");
  const [liquidando, setLiquidando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rentabilidadNum = parseFloat(rentabilidadObtenida);
  const rentabilidadIngresadaValida =
    rentabilidadObtenida.trim() !== "" &&
    Number.isFinite(rentabilidadNum) &&
    rentabilidadNum >= 0;
  const formularioValido = cumplioLoAcordado || rentabilidadIngresadaValida;

  const interesAAcreditar = cumplioLoAcordado
    ? plazoFijo.interesEstimado
    : rentabilidadIngresadaValida
      ? rentabilidadNum
      : null;

  const confirmar = async () => {
    if (!formularioValido) return;
    setLiquidando(true);
    setError(null);
    try {
      await liquidarPlazoFijo(
        plazoFijo.id,
        cumplioLoAcordado ? undefined : rentabilidadNum
      );
      await refrescar();
      onClose();
    } catch (e) {
      const yaResuelto = mensajeYaResuelto(e);
      if (yaResuelto) {
        onYaResuelto(yaResuelto);
        onClose();
        await Promise.all([recargar(), refrescar()]);
        return;
      }
      setError(e instanceof Error ? e.message : "No se pudo liquidar el plazo fijo.");
    } finally {
      setLiquidando(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-xl border border-border bg-surface p-6">
        <h3 className="text-sm font-semibold text-foreground">Liquidar plazo fijo</h3>
        <p className="mt-2 text-xs text-foreground-muted">
          {formatMonto(plazoFijo.monto, plazoFijo.divisa)} al {plazoFijo.tasaTna}% TNA
          · vencimiento {plazoFijo.fechaVencimiento}.
        </p>

        <label className="mt-4 flex items-start gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={cumplioLoAcordado}
            onChange={(e) => setCumplioLoAcordado(e.target.checked)}
          />
          <span>¿Se cumplió la fecha y se pagó el interés acordado?</span>
        </label>

        {cumplioLoAcordado ? (
          <p className="mt-3 text-xs text-foreground-muted">
            Se acredita el interés proyectado:{" "}
            <span className="text-risk-green">
              +{formatMonto(plazoFijo.interesEstimado, plazoFijo.divisa)}
            </span>{" "}
            (total {formatMonto(plazoFijo.monto + plazoFijo.interesEstimado, plazoFijo.divisa)}).
          </p>
        ) : (
          <label className="mt-3 flex flex-col gap-1">
            <span className={labelClasses}>Colocar rentabilidad obtenida</span>
            <input
              type="number"
              step="any"
              min={0}
              className={inputClasses}
              value={rentabilidadObtenida}
              onChange={(e) => setRentabilidadObtenida(e.target.value)}
              placeholder="0"
            />
            {rentabilidadObtenida.trim() !== "" && !rentabilidadIngresadaValida && (
              <p className="text-xs text-risk-red">Ingresá un número mayor o igual a 0.</p>
            )}
            {interesAAcreditar !== null && (
              <p className="text-xs text-foreground-muted">
                Total a acreditar: {formatMonto(plazoFijo.monto + interesAAcreditar, plazoFijo.divisa)}.
              </p>
            )}
          </label>
        )}

        {error && <p className="mt-3 text-xs text-risk-red">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={liquidando}
            className="rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground-muted hover:bg-surface-muted disabled:opacity-60"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={confirmar}
            disabled={liquidando || !formularioValido}
            className="rounded-md bg-brand px-4 py-2 text-sm font-semibold text-brand-foreground hover:opacity-90 disabled:opacity-60"
          >
            {liquidando ? "Liquidando..." : "Confirmar liquidación"}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Plazos fijos "en ejecución" (no liquidados), con la acción de liquidar.
 * Antes filtraba por fecha de vencimiento (solo los no vencidos) y no tenía
 * acción; ahora muestra TODOS los no liquidados —venzan hoy, en el futuro, o
 * ya vencidos— porque liquidar es una acción de este módulo, no de Historial
 * (ver OPS-BUG-04). "Vencido" queda como dato informativo, no como filtro.
 */
function TablaPlazosFijosPendientes({
  onYaResuelto,
}: {
  onYaResuelto: (mensaje: string) => void;
}) {
  const { plazosFijos, loading, error } = usePlazosFijos();
  const [moneda, setMoneda] = useState<FiltroMoneda>("todas");
  const [liquidando, setLiquidando] = useState<PlazoFijo | null>(null);

  const abiertos = plazosFijos
    .filter((pf) => pf.estado !== "liquidado")
    .sort((a, b) => a.fechaVencimiento.localeCompare(b.fechaVencimiento));

  const filtrados =
    moneda === "todas" ? abiertos : abiertos.filter((pf) => pf.divisa === moneda);

  const {
    visibles,
    totalCount,
    mostrarVerMas,
    mostrarMinimizar,
    mostrarPaginador,
    pagina,
    totalPaginas,
    verMas,
    colapsar,
    irAPagina,
  } = useListaPaginada(filtrados, { conMinimizar: true });

  if (error) {
    return (
      <div className="rounded-lg border border-risk-red-border bg-risk-red-bg p-4 text-sm text-risk-red">
        {error}
      </div>
    );
  }

  if (loading) {
    return <p className="text-sm text-foreground-muted">Cargando plazos fijos...</p>;
  }

  if (abiertos.length === 0) {
    return (
      <p className="text-sm text-foreground-muted">
        No tiene plazos fijos en ejecución en este momento.
      </p>
    );
  }

  return (
    <>
      <div className="mb-4">
        <FiltroChips
          opciones={OPCIONES_MONEDA}
          value={moneda}
          onChange={setMoneda}
          ariaLabel="Filtrar por moneda"
        />
      </div>

      {filtrados.length === 0 ? (
        <p className="text-sm text-foreground-muted">
          No hay plazos fijos en {moneda} en ejecución.
        </p>
      ) : (
        <>
      <div className="flex flex-col gap-3 md:hidden">
        {visibles.map((pf) => (
          <div key={pf.id} className="rounded-xl border border-border bg-surface p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium text-foreground">
                  {formatMonto(pf.monto, pf.divisa)}
                </p>
                <p className="flex items-center gap-2 text-xs text-foreground-muted">
                  Vence el {pf.fechaVencimiento}
                  <BadgeVencido fechaVencimiento={pf.fechaVencimiento} />
                </p>
              </div>
              <p className="shrink-0 text-right text-sm font-medium text-risk-green">
                +{formatMonto(pf.interesEstimado, pf.divisa)}
              </p>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border pt-3 text-xs">
              <p className="text-foreground-muted">
                TNA <span className="block text-foreground">{pf.tasaTna}%</span>
              </p>
              <p className="text-foreground-muted">
                Plazo <span className="block text-foreground">{pf.plazoDias} días</span>
              </p>
              <p className="text-foreground-muted">
                Fecha inicio{" "}
                <span className="block text-foreground">{pf.fechaInicio}</span>
              </p>
              <p className="text-foreground-muted">
                Días restantes{" "}
                <span className="block text-foreground">
                  {diasRestantes(pf.fechaVencimiento)}
                </span>
              </p>
              <p className="text-foreground-muted">
                Total proyectado{" "}
                <span className="block text-foreground">
                  {formatMonto(pf.monto + pf.interesEstimado, pf.divisa)}
                </span>
              </p>
            </div>

            <button
              type="button"
              onClick={() => setLiquidando(pf)}
              className="mt-3 w-full rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-surface-muted"
            >
              Liquidar
            </button>
          </div>
        ))}
      </div>

      <div className="hidden overflow-x-auto rounded-xl border border-border bg-surface md:block">
        <table className="w-full min-w-[820px] text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-foreground-muted">
              <th className="px-4 py-3 font-medium">Monto</th>
              <th className="px-4 py-3 font-medium">TNA</th>
              <th className="px-4 py-3 font-medium">Plazo</th>
              <th className="px-4 py-3 font-medium">Fecha inicio</th>
              <th className="px-4 py-3 font-medium">Vencimiento</th>
              <th className="px-4 py-3 font-medium">Días restantes</th>
              <th className="px-4 py-3 font-medium">Interés proyectado</th>
              <th className="px-4 py-3 font-medium">Total proyectado</th>
              <th className="px-4 py-3 font-medium"></th>
            </tr>
          </thead>
          <tbody>
            {visibles.map((pf) => (
              <tr key={pf.id} className="border-b border-border last:border-0">
                <td className="px-4 py-3 font-medium text-foreground">
                  {formatMonto(pf.monto, pf.divisa)}
                </td>
                <td className="px-4 py-3 text-foreground-muted">{pf.tasaTna}%</td>
                <td className="px-4 py-3 text-foreground-muted">{pf.plazoDias} días</td>
                <td className="px-4 py-3 text-foreground-muted">{pf.fechaInicio}</td>
                <td className="px-4 py-3 text-foreground-muted">
                  <span className="flex items-center gap-2">
                    {pf.fechaVencimiento}
                    <BadgeVencido fechaVencimiento={pf.fechaVencimiento} />
                  </span>
                </td>
                <td className="px-4 py-3 text-foreground-muted">
                  {diasRestantes(pf.fechaVencimiento)}
                </td>
                <td className="px-4 py-3 font-medium text-risk-green">
                  +{formatMonto(pf.interesEstimado, pf.divisa)}
                </td>
                <td className="px-4 py-3 font-medium text-foreground">
                  {formatMonto(pf.monto + pf.interesEstimado, pf.divisa)}
                </td>
                <td className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => setLiquidando(pf)}
                    className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-surface-muted"
                  >
                    Liquidar
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ControlesListaPaginada
        visiblesCount={visibles.length}
        totalCount={totalCount}
        mostrarVerMas={mostrarVerMas}
        mostrarMinimizar={mostrarMinimizar}
        mostrarPaginador={mostrarPaginador}
        pagina={pagina}
        totalPaginas={totalPaginas}
        verMas={verMas}
        colapsar={colapsar}
        irAPagina={irAPagina}
      />
        </>
      )}

      {liquidando && (
        <LiquidarPlazoFijoModal
          plazoFijo={liquidando}
          onClose={() => setLiquidando(null)}
          onYaResuelto={onYaResuelto}
        />
      )}
    </>
  );
}

const tabs = [
  { id: "acciones", label: "Acciones" },
  { id: "cedears", label: "CEDEARs" },
  { id: "crypto-futuros", label: "Cripto futuros" },
  { id: "crypto-spot", label: "Cripto spot" },
  { id: "plazos-fijos", label: "Plazos Fijos" },
] as const;

type TabId = (typeof tabs)[number]["id"];

const tabIds = tabs.map((t) => t.id) as readonly string[];

export default function PosicionesAbiertasPage() {
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tabInicial: TabId = tabIds.includes(tabParam ?? "")
    ? (tabParam as TabId)
    : "acciones";
  const [tab, setTab] = useState<TabId>(tabInicial);
  const [aviso, setAviso] = useState<string | null>(null);

  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="mb-4 text-lg font-semibold text-foreground">
        Posiciones Abiertas
      </h1>

      {aviso && (
        <div
          role="status"
          className="mb-4 flex items-start justify-between gap-3 rounded-lg border border-risk-yellow-border bg-risk-yellow-bg p-4 text-sm text-risk-yellow"
        >
          <p>{aviso}</p>
          <button
            type="button"
            onClick={() => setAviso(null)}
            className="shrink-0 font-medium underline"
          >
            Entendido
          </button>
        </div>
      )}

      <div className="mb-6 flex flex-wrap gap-2 border-b border-border">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${
              tab === t.id
                ? "border-brand text-foreground"
                : "border-transparent text-foreground-muted hover:text-foreground"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "acciones" && (
        <TablaOperacionesAbiertas
          key="acciones"
          tipoActivo="acciones"
          subTipoActivo="usd"
          mensajeVacio="No tiene posiciones abiertas de Acciones en este momento."
          onYaResuelto={setAviso}
        />
      )}
      {tab === "cedears" && (
        <TablaOperacionesAbiertas
          key="cedears"
          tipoActivo="acciones"
          subTipoActivo="cedear"
          mensajeVacio="No tiene posiciones abiertas de CEDEARs en este momento."
          onYaResuelto={setAviso}
        />
      )}
      {tab === "crypto-futuros" && (
        <TablaOperacionesAbiertas
          key="crypto-futuros"
          tipoActivo="crypto"
          subTipoActivo="futuros"
          mensajeVacio="No tiene posiciones abiertas de Cripto futuros en este momento."
          onYaResuelto={setAviso}
          filtroDireccion
        />
      )}
      {tab === "crypto-spot" && (
        <TablaOperacionesAbiertas
          key="crypto-spot"
          tipoActivo="crypto"
          subTipoActivo="spot"
          mensajeVacio="No tiene posiciones abiertas de Cripto spot en este momento."
          onYaResuelto={setAviso}
        />
      )}
      {tab === "plazos-fijos" && <TablaPlazosFijosPendientes onYaResuelto={setAviso} />}
    </div>
  );
}
