import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";
import PosicionesAbiertasPage from "@/app/(app)/posiciones-abiertas/page";
import { CuentasProvider } from "@/context/CuentasContext";
import { PlazosFijosProvider } from "@/context/PlazosFijosContext";
import { TradesProvider } from "@/context/TradesContext";
import { fetchSaldos } from "@/lib/cuentasApi";
import { fetchMovimientosCuenta } from "@/lib/movimientosCuentaApi";
import { fetchPlazosFijos, liquidarPlazoFijo } from "@/lib/plazosFijosApi";
import { cerrarOperacion, fetchTrades } from "@/lib/tradesApi";
import type { PlazoFijo, Trade } from "@/types/trading";

// Se prueban la página y los contexts reales; solo se reemplaza lo que sale a la
// red (los módulos de `lib/`), la URL y el portafolio activo.
const url = vi.hoisted(() => ({ tab: "acciones" }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams({ tab: url.tab }),
}));
vi.mock("@/context/PortafoliosContext", () => ({
  TODOS_LOS_PORTAFOLIOS: "todos",
  usePortafolios: () => ({ portafolioActivoId: "p1" }),
}));
vi.mock("@/lib/supabase/client", () => ({ isSupabaseConfigured: true, supabase: {} }));
vi.mock("@/lib/tradesApi", () => ({
  fetchTrades: vi.fn(),
  abrirOperacion: vi.fn(),
  cerrarOperacion: vi.fn(),
}));
vi.mock("@/lib/plazosFijosApi", () => ({
  fetchPlazosFijos: vi.fn(),
  insertPlazoFijo: vi.fn(),
  liquidarPlazoFijo: vi.fn(),
}));
vi.mock("@/lib/cuentasApi", () => ({
  fetchSaldos: vi.fn(),
  registrarMovimientoCuenta: vi.fn(),
  setSaldoInicial: vi.fn(),
}));
vi.mock("@/lib/movimientosCuentaApi", () => ({ fetchMovimientosCuenta: vi.fn() }));

const operacion: Trade = {
  id: "op1",
  portafolioId: "p1",
  activo: "AAPL",
  tipoActivo: "acciones",
  subTipoActivo: "usd",
  tipoOperacion: "long",
  divisa: "USD",
  precioEntrada: 222,
  cantidad: 2,
  fechaEntrada: "2026-01-10",
  estado: "abierta",
};

const plazo: PlazoFijo = {
  id: "pf1",
  portafolioId: "p1",
  monto: 250000,
  divisa: "ARS",
  tasaTna: 66,
  plazoDias: 1,
  fechaInicio: "2026-01-10",
  fechaVencimiento: "2026-01-11",
  interesEstimado: 452.05,
  estado: "pendiente",
};

beforeEach(() => {
  vi.resetAllMocks();
  url.tab = "acciones";
  vi.mocked(fetchTrades).mockResolvedValue([]);
  vi.mocked(fetchPlazosFijos).mockResolvedValue([]);
  vi.mocked(fetchSaldos).mockResolvedValue([]);
  vi.mocked(fetchMovimientosCuenta).mockResolvedValue([]);
});

function renderPagina() {
  render(
    <CuentasProvider>
      <TradesProvider>
        <PlazosFijosProvider>
          <PosicionesAbiertasPage />
        </PlazosFijosProvider>
      </TradesProvider>
    </CuentasProvider>
  );
  return userEvent.setup();
}

/** Abre el diálogo de cierre, carga el precio y confirma. */
async function confirmarCierre(user: ReturnType<typeof userEvent.setup>) {
  // La tarjeta móvil y la tabla conviven en el DOM: hay dos botones por fila.
  const [cerrar] = await screen.findAllByRole("button", { name: "Cerrar" });
  await user.click(cerrar);
  const precio = screen.getByText("Precio de salida").parentElement as HTMLElement;
  await user.type(within(precio).getByRole("spinbutton"), "230");
  await user.click(screen.getByRole("button", { name: "Confirmar cierre" }));
}

async function confirmarLiquidacion(user: ReturnType<typeof userEvent.setup>) {
  const [liquidar] = await screen.findAllByRole("button", { name: "Liquidar" });
  await user.click(liquidar);
  await user.click(screen.getByRole("button", { name: "Confirmar liquidación" }));
}

describe("cierre repetido desde una pantalla desactualizada (OPS-BUG-10)", () => {
  beforeEach(() => {
    // Primera lectura: la posición figura abierta. Las siguientes: ya no está.
    vi.mocked(fetchTrades).mockResolvedValueOnce([operacion]);
    vi.mocked(cerrarOperacion).mockRejectedValue(new Error("OPERACION_YA_CERRADA"));
  });

  test("lo explica en lenguaje claro, sin el código interno", async () => {
    const user = renderPagina();
    await confirmarCierre(user);

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Esta operación ya había sido cerrada. Este intento no modificó sus saldos."
    );
    expect(screen.queryByText(/OPERACION_YA_CERRADA/)).not.toBeInTheDocument();
  });

  test("cierra el diálogo y actualiza la lista, los saldos y los movimientos", async () => {
    const user = renderPagina();
    await confirmarCierre(user);

    expect(
      await screen.findByText("No tiene posiciones abiertas de Acciones en este momento.")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Confirmar cierre" })
    ).not.toBeInTheDocument();
    expect(fetchSaldos).toHaveBeenCalledTimes(2);
    expect(fetchMovimientosCuenta).toHaveBeenCalledTimes(2);
  });

  test("el aviso se descarta con Entendido", async () => {
    const user = renderPagina();
    await confirmarCierre(user);

    await user.click(await screen.findByRole("button", { name: "Entendido" }));

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

describe("liquidación repetida desde una pantalla desactualizada (OPS-BUG-10)", () => {
  beforeEach(() => {
    url.tab = "plazos-fijos";
    vi.mocked(fetchPlazosFijos).mockResolvedValueOnce([plazo]);
    vi.mocked(liquidarPlazoFijo).mockRejectedValue(new Error("PLAZO_YA_LIQUIDADO"));
  });

  test("lo explica en lenguaje claro, sin el código interno", async () => {
    const user = renderPagina();
    await confirmarLiquidacion(user);

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Este plazo fijo ya había sido liquidado. Este intento no modificó sus saldos."
    );
    expect(screen.queryByText(/PLAZO_YA_LIQUIDADO/)).not.toBeInTheDocument();
  });

  test("cierra el diálogo y actualiza la lista, los saldos y los movimientos", async () => {
    const user = renderPagina();
    await confirmarLiquidacion(user);

    expect(
      await screen.findByText("No tiene plazos fijos en ejecución en este momento.")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Confirmar liquidación" })
    ).not.toBeInTheDocument();
    expect(fetchSaldos).toHaveBeenCalledTimes(2);
    expect(fetchMovimientosCuenta).toHaveBeenCalledTimes(2);
  });
});

describe("otros errores al cerrar o liquidar", () => {
  test("un fallo distinto deja el diálogo de cierre abierto con su mensaje", async () => {
    vi.mocked(fetchTrades).mockResolvedValue([operacion]);
    vi.mocked(cerrarOperacion).mockRejectedValue(new Error("Failed to fetch"));
    const user = renderPagina();
    await confirmarCierre(user);

    expect(await screen.findByText("Failed to fetch")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirmar cierre" })).toBeEnabled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("un fallo distinto deja el diálogo de liquidación abierto con su mensaje", async () => {
    url.tab = "plazos-fijos";
    vi.mocked(fetchPlazosFijos).mockResolvedValue([plazo]);
    vi.mocked(liquidarPlazoFijo).mockRejectedValue(new Error("Failed to fetch"));
    const user = renderPagina();
    await confirmarLiquidacion(user);

    expect(await screen.findByText("Failed to fetch")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Confirmar liquidación" })
    ).toBeEnabled();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
