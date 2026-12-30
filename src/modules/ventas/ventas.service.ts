import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, QueryRunner } from 'typeorm';
import { listarRegistroDevoluciones } from '../devoluciones/registro-devolucion';
import { AuditoriaService, type EntradaAuditoria } from '../auditoria/auditoria.service';
import { RevisionesVentaService, type OrigenRevision } from './revisiones-venta.service';
import { CreateVentaDto } from './dto/create-venta.dto';
import { ConfigService } from '@nestjs/config';
import { TraspasoEstadosService } from '../productos/traspaso-estados.service';
import { ProductosService } from '../productos/productos.service';
import { mensajeBajoMinimo, preciosBajoMinimo, preciosMinimos, validarPreciosMinimos } from './precio-minimo';
import { PagosQrService } from '../pagos-qr/pagos-qr.service';
import { UsuariosService, type Firmante } from '../usuarios/usuarios.service';
import { AutorizacionPrecioDto } from './dto/autorizacion-precio.dto';
import { RevisarVentaDto } from './dto/revisar-venta.dto';
import { COD_SUC_PRINCIPAL as COD_SUC_MOTORZONE } from '../almacenes/almacenes.constants';
import { conAlmacenVenta, registrarAlmacenVenta, sqlAlmacenVenta } from './almacen-venta';

/** Marca de revisión en la descripción de auditoría de la venta. */
const MARCA_REVISION = '-revisado por:';
const ACCIONES_ALTA_VENTA = ['PREVENTA', 'CREAR'];



@Injectable()
export class VentasService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    private readonly traspasoEstados: TraspasoEstadosService,
    private readonly productosService: ProductosService,
    private readonly auditoria: AuditoriaService,
    private readonly pagosQr: PagosQrService,
    private readonly usuarios: UsuariosService,
    private readonly revisiones: RevisionesVentaService,
  ) {}

  /** Mensaje cuando el vendedor aún tiene una preventa sin revisar. */
  private mensajePendiente(p: { codVenta: string }) {
    return `Tu preventa ${p.codVenta} todavía no fue revisada. Un revisor tiene que firmarla `
      + '(desde tu PC o desde "Revisiones pendientes") antes de registrar otra preventa.';
  }

  /** Preventa del vendedor que espera revisión (null si no tiene). */
  async revisionPendienteDe(cod_usu: string) {
    return this.revisiones.pendienteDeVendedor(cod_usu);
  }

  /** Preventas de la empresa que esperan la firma de un revisor. */
  async revisionesPendientes(cod_emp: string) {
    return this.revisiones.listarPendientes(cod_emp);
  }

  // ─────────────────────────────────────────
  // Generar COD_VENTA: {COD_USU(7)}{YYYY(4)}{secuencial(3)}
  // ─────────────────────────────────────────
  private async generarCodVenta(cod_usu: string, db: { query(sql: string, params?: unknown[]): Promise<any> } = this.dataSource): Promise<string> {
    const year = new Date().getFullYear().toString();
    const prefix = `${cod_usu}${year}`;

    // Dentro de una transacción, UPDLOCK evita que dos ventas tomen el mismo correlativo
    const result = await db.query(`
      SELECT TOP 1 COD_VENTA
      FROM VENTA WITH (UPDLOCK, HOLDLOCK)
      WHERE COD_VENTA LIKE @0
      ORDER BY COD_VENTA DESC
    `, [`${prefix}%`]);

    let secuencial = 1;
    if (result.length > 0) {
      const ultimo = result[0].COD_VENTA as string;
      const ultimoSec = parseInt(ultimo.slice(-3), 10);
      secuencial = ultimoSec + 1;
    }

    const sec = secuencial.toString().padStart(3, '0');
    return `${prefix}${sec}`;
  }

  /**
   * Firma del Administrador que autoriza vender por debajo del precio Mayor.
   * Usuario activo de la empresa, con rol Administrador y su contraseña.
   */
  async verificarAutorizacionPrecio(a: AutorizacionPrecioDto, cod_emp: string): Promise<Firmante> {
    return this.usuarios.verificarFirma(a.cod_usu_admin, a.password_admin, cod_emp, 'Administrador');
  }

  // ─────────────────────────────────────────
  // Registrar venta contado
  // ─────────────────────────────────────────
  async create(dto: CreateVentaDto, cod_usu: string, cod_emp: string) {
    // Una preventa a la vez: hasta que un revisor firme la anterior
    const esPreventa = (dto.estado ?? 'C') === 'P';
    const conRevision = esPreventa && (await this.revisiones.disponible());
    if (conRevision) {
      const pendiente = await this.revisiones.pendienteDeVendedor(cod_usu);
      if (pendiente) throw new ConflictException(this.mensajePendiente(pendiente));
    }

    // Precio entero y no por debajo del precio Mayor (en Bs, al dólar paralelo
    // vigente), salvo que un Administrador lo autorice con su firma.
    const bajos = await preciosBajoMinimo(
      this.dataSource, cod_emp,
      dto.items.map((i) => ({ id_fab: i.id_fab, precio: i.precio_venta })),
      dto.descuento ?? 0,
    );
    let autorizador: Firmante | null = null;
    if (bajos.length) {
      if (!dto.autorizacion) {
        throw new BadRequestException(
          `${mensajeBajoMinimo(bajos[0])} Para venderlo así, use "Confirmar venta bajo autorización".`,
        );
      }
      autorizador = await this.verificarAutorizacionPrecio(dto.autorizacion, cod_emp);
    }

    // Pago por QR: firma el dueño de la cuenta QR antes de registrar nada.
    // Si la firma falla, no se registra la venta y se puede elegir otra forma de pago.
    const cuentaQr = await this.pagosQr.verificarCuenta(dto.pago, cod_emp);

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Mismo control dentro de la transacción, con bloqueo (dos preventas a la vez)
      if (conRevision) {
        const pendiente = await this.revisiones.pendienteDeVendedor(cod_usu, queryRunner);
        if (pendiente) throw new ConflictException(this.mensajePendiente(pendiente));
      }

      const venta = await this.registrarVentaEnTransaccion(queryRunner, {
        cod_usu,
        cod_cli: dto.cod_cli,
        items: dto.items,
        obs: dto.obs,
        estado: dto.estado,
        factura: dto.factura,
        descuento: dto.descuento,
      });

      if (cuentaQr) {
        await this.pagosQr.registrar(queryRunner, {
          cod_emp, tipo: 'VENTA', documento: venta.cod_venta, monto: venta.total,
          cuenta: cuentaQr, cod_usu_registra: cod_usu,
        });
      }

      const registroVenta: EntradaAuditoria = {
        cod_usu, modulo: 'VENTA', accion: esPreventa ? 'PREVENTA' : 'CREAR',
        documento: venta.cod_venta,
        descripcion: `Venta ${venta.cod_venta} por Bs ${venta.total.toFixed(2)} (${dto.items.length} producto(s))`
          + this.pagosQr.sufijoAuditoria(cuentaQr)
          + (autorizador ? ` · bajo el precio Mayor, autorizada por ${autorizador.nombreCompleto}` : ''),
        despues: {
          ...(autorizador ? { autorizacionPrecio: { cod_usu: autorizador.cod_usu, nombre: autorizador.nombreCompleto } } : {}),
          pago: cuentaQr ? { metodo: 'QR', cuentaQr: cuentaQr.cod_usu, nombreCuentaQr: cuentaQr.nombreCompleto } : { metodo: 'EFECTIVO' },
          cliente: dto.cod_cli, total: venta.total, estado: dto.estado ?? 'C', descuento: dto.descuento ?? 0,
          items: dto.items.map((i) => ({ id_fab: i.id_fab, cod_fab: i.cod_fab, cantidad: i.cantidad, precio: i.precio_venta })),
        },
      };
      if (conRevision) {
        // El registro de la preventa se sube a Auditoría recién cuando un revisor firma
        await this.revisiones.registrarPendiente(queryRunner, {
          cod_venta: venta.cod_venta, cod_emp, cod_usu, auditoria: registroVenta,
        });
      } else {
        await this.auditoria.registrar(registroVenta, queryRunner);
      }

      // Registro aparte, a nombre del Administrador que firmó
      if (autorizador) {
        const codFab = new Map(dto.items.map((i) => [Number(i.id_fab), i]));
        const motivo = dto.autorizacion?.motivo?.trim() || null;
        await this.auditoria.registrar({
          cod_usu: autorizador.cod_usu, modulo: 'VENTA', accion: 'AUTORIZAR_PRECIO',
          documento: venta.cod_venta,
          descripcion: `Autorizó vender ${bajos.length} producto(s) bajo el precio Mayor en la venta ${venta.cod_venta} de ${cod_usu}`
            + (motivo ? `. Motivo: ${motivo}` : ''),
          despues: {
            vendedor: cod_usu,
            autorizadoPor: { cod_usu: autorizador.cod_usu, nombre: autorizador.nombreCompleto },
            motivo,
            productos: bajos.map((b) => ({
              id_fab: b.id_fab, cod_fab: codFab.get(b.id_fab)?.cod_fab ?? null, descripcion: b.descPro,
              cantidad: codFab.get(b.id_fab)?.cantidad ?? null, precio: b.precio, precioMayor: b.minimo,
            })),
          },
        }, queryRunner);
      }

      await queryRunner.commitTransaction();

      return {
        autorizadoPor: autorizador?.nombreCompleto ?? null,
        cod_venta: venta.cod_venta,
        total: venta.total,
        items: dto.items.length,
        pagoQr: cuentaQr?.nombreCompleto ?? null,
        revisionPendiente: conRevision,
        message: 'Venta registrada correctamente',
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Registra una venta al contado dentro de la transacción del llamador (la usa
   * también el cambio de producto en una devolución): valida stock en MOTOR ZONE
   * con bloqueo, inserta cabecera y detalle, descuenta stock y lo asigna a las
   * salidas a venta pendientes del vendedor.
   */
  async registrarVentaEnTransaccion(
    queryRunner: QueryRunner,
    v: {
      cod_usu: string;
      cod_cli: number;
      items: { id_fab: number; cod_fab: string; cantidad: number; precio_venta: number; prec_lista: number; existencia?: number }[];
      obs?: string;
      estado?: string;
      factura?: boolean;
      descuento?: number;
    },
  ): Promise<{ cod_venta: string; total: number }> {
    // 1. Validar stock exclusivamente en MOTOR ZONE (00011), bloqueando la fila
    for (const item of v.items) {
      const stock = await queryRunner.query(`
        SELECT CANTIDAD
        FROM SUC_PRO_PROV WITH (UPDLOCK, ROWLOCK)
        WHERE ID_FAB = @0 AND COD_SUC = @1
      `, [item.id_fab, COD_SUC_MOTORZONE]);

      const disponible = stock.length > 0 ? Number(stock[0].CANTIDAD) : 0;
      const pedido = v.items.filter((x) => x.id_fab === item.id_fab).reduce((s, x) => s + x.cantidad, 0);
      if (disponible < pedido) {
        throw new BadRequestException(
          `Stock insuficiente en MOTOR ZONE para ID_FAB ${item.id_fab}. ` +
          `Disponible: ${disponible}, solicitado: ${pedido}. Debe realizar un traspaso previo desde otro almacén.`
        );
      }
    }

    // 2. Calcular total
    const descuento = v.descuento ?? 0;
    const totalBruto = v.items.reduce((sum, i) => sum + i.precio_venta * i.cantidad, 0);
    const totalFinal = totalBruto * (1 - descuento / 100);

    // 3. Generar código
    const cod_venta = await this.generarCodVenta(v.cod_usu, queryRunner);
    const fecha = new Date();

    // Insertar cabecera VENTA
    await queryRunner.query(`
      INSERT INTO VENTA (
        COD_VENTA, FECHA, COD_USU, TIPO, TOTAL, OBS,
        COD_CLI, ESTADO, FACTURA, DESC_PROF, COD_INI,
        TIPO_VENTA, TOTAL_INI, saw, fecha_envio, dolarParalelo
      ) VALUES (
        @0, @1, @2, @3, @4, @5,
        @6, @7, @8, @9, @10,
        @11, @12, @13, @14, @15
      )
    `, [
      cod_venta, fecha, v.cod_usu, 'CONTADO', totalFinal, v.obs ?? '',
      v.cod_cli, v.estado ?? 'C', v.factura ? 1 : 0, descuento, v.cod_usu,
      'CO', totalFinal, 'N', fecha, 0,
    ]);

    // VENTA no guarda el almacén: se anota de dónde sale el stock (bloque 21)
    await registrarAlmacenVenta(queryRunner, cod_venta, COD_SUC_MOTORZONE);

    // Insertar items y descontar stock
    for (let i = 0; i < v.items.length; i++) {
      const item = v.items[i];

      await queryRunner.query(`
        INSERT INTO DET_VENTA (
          COD_VENTA, COD_FAB, CANTIDAD, PRECIO_VENTA,
          PREC_LISTA, DOLAR, DESC_UNIT, NRO,
          PLIS_BS, p_fob, existencia, ID_FAB
        ) VALUES (
          @0, @1, @2, @3,
          @4, @5, @6, @7,
          @8, @9, @10, @11
        )
      `, [
        cod_venta, item.cod_fab, item.cantidad, item.precio_venta,
        item.prec_lista, item.precio_venta, 0, i + 1,
        0, 0, item.existencia ?? item.cantidad, item.id_fab,
      ]);

      // Descontar stock exclusivamente de MOTOR ZONE (00011)
      await queryRunner.query(`
        UPDATE SUC_PRO_PROV
        SET CANTIDAD = CANTIDAD - @0
        WHERE ID_FAB = @1 AND COD_SUC = @2
      `, [item.cantidad, item.id_fab, COD_SUC_MOTORZONE]);
    }

    return { cod_venta, total: totalFinal };
  }

  // ─────────────────────────────────────────
  // Listar ventas con filtros
  // ─────────────────────────────────────────
  async findAll(
    fecha?: string,
    fechaFin?: string,
    cod_suc?: string,
    page = 1,
    limit = 20,
    estado?: string,
    cod_emp?: string,
    /** Confirmar venta: preventas (P) y confirmadas que aún esperan revisión. */
    pendientes = false,
  ) {
    const skip = (page - 1) * limit;
    const conRevision = pendientes && (await this.revisiones.disponible());
    const params: any[] = [];
    const conditions: string[] = [];

    if (fecha && fechaFin) {
      params.push(fecha, fechaFin);
      conditions.push(`v.FECHA >= @${params.length - 2} AND v.FECHA < DATEADD(DAY, 1, @${params.length - 1})`);
    } else if (fecha) {
      params.push(fecha);
      conditions.push(`v.FECHA >= @${params.length - 1} AND v.FECHA < DATEADD(DAY, 1, @${params.length - 1})`);
    }

    if (pendientes) {
      conditions.push(conRevision
        ? `(v.ESTADO = 'P' OR (v.ESTADO = 'C' AND EXISTS (
             SELECT 1 FROM SISTEMA_VENTA_REVISION svr WHERE svr.COD_VENTA = v.COD_VENTA AND svr.ESTADO = 'P')))`
        : `v.ESTADO = 'P'`);
    } else if (estado) {
      const estados = estado.split(',').map(e => e.trim()).filter(Boolean);
      const placeholders = estados.map((_, i) => `@${params.length + i}`);
      params.push(...estados);
      conditions.push(`v.ESTADO IN (${placeholders.join(', ')})`);
    }

    if (cod_suc) {
      params.push(cod_suc);
      conditions.push(`v.COD_INI = @${params.length - 1}`);
    }

    if (cod_emp) {
      params.push(cod_emp);
      conditions.push(`ue.COD_EMP = @${params.length - 1}`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const pending = estado === 'P' || pendientes;

    params.push(skip, limit);
    const skipIdx = params.length - 2;
    const limitIdx = params.length - 1;

    const joinEmpresa = `
      INNER JOIN USUARIO u ON u.COD_USU = v.COD_USU
      INNER JOIN SUCURSAL ue ON ue.COD_SUC = u.COD_SUC
    `;

    const ventasQuery = pending ? `
      SELECT
        v.COD_VENTA as codVenta,
        v.FECHA as fecha,
        v.TOTAL as total,
        0 as totalDevuelto,
        v.ESTADO as estado,
        v.FACTURA as factura,
        v.TIPO_VENTA as tipoVenta,
        v.DESC_PROF as descuento,
        v.COD_USU as codUsu,
        LTRIM(RTRIM(ISNULL(u.NOM_USU, '') + ' ' + ISNULL(u.AP_USU, ''))) as nomVendedor,
        c.NOM_CLI as nomCliente,
        c.APE_CLI as apeCliente,
        c.RAZON_SOCIAL as razonSocial
      FROM VENTA v
      ${joinEmpresa}
      LEFT JOIN CLIENTE c ON c.cod_cli = v.COD_CLI
      ${where}
      ORDER BY v.FECHA DESC
      OFFSET @${skipIdx} ROWS FETCH NEXT @${limitIdx} ROWS ONLY
    ` : `
      SELECT
        v.COD_VENTA as codVenta,
        v.FECHA as fecha,
        (v.TOTAL - ISNULL(d_tot.TOTAL_DEV, 0)) as total,
        ISNULL(d_tot.TOTAL_DEV, 0) as totalDevuelto,
        v.ESTADO as estado,
        v.FACTURA as factura,
        v.TIPO_VENTA as tipoVenta,
        v.DESC_PROF as descuento,
        v.COD_USU as codUsu,
        LTRIM(RTRIM(ISNULL(u.NOM_USU, '') + ' ' + ISNULL(u.AP_USU, ''))) as nomVendedor,
        c.NOM_CLI as nomCliente,
        c.APE_CLI as apeCliente,
        c.RAZON_SOCIAL as razonSocial
      FROM VENTA v
      ${joinEmpresa}
      LEFT JOIN CLIENTE c ON c.cod_cli = v.COD_CLI
      OUTER APPLY (
        SELECT SUM(dd.TOTAL) as TOTAL_DEV
        FROM DET_DEVOLUCION dd
        WHERE dd.COD_VENTA = v.COD_VENTA
      ) d_tot
      ${where}
      ORDER BY v.FECHA DESC
      OFFSET @${skipIdx} ROWS FETCH NEXT @${limitIdx} ROWS ONLY
    `;

    const ventas = await this.dataSource.query(ventasQuery, params);

    const countParams = params.slice(0, -2);
    const countResult = await this.dataSource.query(`
      SELECT COUNT_BIG(*) as total
      FROM VENTA v
      ${joinEmpresa}
      ${where}
    `, countParams);

    const total = Number(countResult[0]?.total ?? 0);

    // Ventas cobradas por QR: nombre de la cuenta (Confirmar venta las pinta de amarillo)
    const cuentas = await this.pagosQr.cuentasPorDocumento('VENTA', ventas.map((v: any) => String(v.codVenta).trim()));
    for (const v of ventas) v.pagoQr = cuentas.get(String(v.codVenta).trim()) ?? null;

    // Revisión: quién firmó (vacío si todavía no) y si está pendiente
    const revs = await this.revisiones.porVentas(ventas.map((v: any) => String(v.codVenta).trim()));
    for (const v of ventas) {
      const r = revs.get(String(v.codVenta).trim());
      v.revisor = r?.revisor ?? null;
      v.revisionPendiente = r?.pendiente ?? false;
    }

    return {
      data: ventas,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // ─────────────────────────────────────────
  // Detalle de una venta
  // ─────────────────────────────────────────
  // ─────────────────────────────────────────
  // Detalle de una venta (Modificado con Opción B)
  // ─────────────────────────────────────────
  // ─────────────────────────────────────────
  // Detalle de una venta (Modificado con Opción B - Cabecera y Items)
  // ─────────────────────────────────────────
  async findOne(cod_venta: string, cod_emp?: string) {
  const params: any[] = [cod_venta];
  let filtroEmp = '';
  if (cod_emp) {
    params.push(cod_emp);
    filtroEmp = 'AND ue.COD_EMP = @1';
  }

  const venta = await this.dataSource.query(`
    SELECT
      v.COD_VENTA  as codVenta,
      v.FECHA      as fecha,
      v.TOTAL      as totalOriginal,
      (v.TOTAL - ISNULL(d_tot.TOTAL_DEV, 0)) as total,
      ISNULL(d_tot.TOTAL_DEV, 0) as totalDevuelto,
      v.ESTADO     as estado,
      v.FACTURA    as factura,
      v.TIPO_VENTA as tipoVenta,
      v.DESC_PROF  as descuento,
      v.OBS        as obs,
      v.COD_USU    as codUsu,
      LTRIM(RTRIM(ISNULL(u.NOM_USU, '') + ' ' + ISNULL(u.AP_USU, ''))) as nomVendedor,
      c.cod_cli    as codCli,
      c.NOM_CLI    as nomCliente,
      c.APE_CLI    as apeCliente,
      c.RAZON_SOCIAL as razonSocial,
      c.NUM_CI_NIT as numCiNit,
      sa.COD_SUC   as codSucVenta,
      sa.NOM_SUC   as nomSucVenta
    FROM VENTA v
    INNER JOIN USUARIO u ON u.COD_USU = v.COD_USU
    INNER JOIN SUCURSAL ue ON ue.COD_SUC = u.COD_SUC
    LEFT JOIN CLIENTE c ON c.cod_cli = v.COD_CLI
    -- almacén del que salió la venta (SIAM o sucursal del vendedor en el legacy)
    LEFT JOIN SUCURSAL sa ON sa.COD_SUC = ${sqlAlmacenVenta('v', await conAlmacenVenta(this.dataSource))}
    LEFT JOIN (
      SELECT COD_VENTA, SUM(TOTAL) as TOTAL_DEV
      FROM DET_DEVOLUCION
      GROUP BY COD_VENTA
    ) d_tot ON d_tot.COD_VENTA = v.COD_VENTA
    WHERE v.COD_VENTA = @0
    ${filtroEmp}
  `, params);

  if (venta.length === 0) {
    throw new NotFoundException(`Venta ${cod_venta} no encontrada`);
  }

    // Consulta de ítems (se mantiene igual al paso anterior)
    const items = await this.dataSource.query(`
      SELECT
        dv.ID_FAB       as idFab,
        dv.COD_FAB      as codFab,
        dv.CANTIDAD     as cantidadOriginal,
        (dv.CANTIDAD - ISNULL(dd.CANTIDAD_DEV, 0)) as cantidad, 
        ISNULL(dd.CANTIDAD_DEV, 0) as cantidadDevuelta,
        dv.PRECIO_VENTA as precioVenta,
        dv.PREC_LISTA   as precLista,
        dv.DESC_UNIT    as descuento,
        p.DESC_PRO      as descPro,
        p.COD_PRO       as codPro
      FROM DET_VENTA dv
      INNER JOIN PROV_PRO pp ON pp.ID_FAB = dv.ID_FAB
      INNER JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
      LEFT JOIN (
        SELECT COD_VENTA, ID_FAB, SUM(CANTIDAD) as CANTIDAD_DEV 
        FROM DET_DEVOLUCION 
        GROUP BY COD_VENTA, ID_FAB
      ) dd ON dd.COD_VENTA = dv.COD_VENTA AND dd.ID_FAB = dv.ID_FAB
      WHERE dv.COD_VENTA = @0
    `, [cod_venta]);

    // Devoluciones firmadas de esta venta: quién registró, qué vendedor firmó, cuándo y a qué almacén
    const devoluciones = await listarRegistroDevoluciones(this.dataSource, 'VENTA', cod_venta);

    // Precio mínimo actual (Mayor en Bs) de cada producto, para Confirmar venta
    if (cod_emp) {
      try {
        const minimos = await preciosMinimos(this.dataSource, cod_emp, items.map((i: any) => Number(i.idFab)));
        for (const it of items) it.precioMinimo = minimos.get(Number(it.idFab))?.minimo ?? 0;
      } catch {
        for (const it of items) it.precioMinimo = 0; // sin dólar paralelo: no se puede calcular
      }
    }
    const cuentas = await this.pagosQr.cuentasPorDocumento('VENTA', [cod_venta]);
    const revisadoPor = await this.revisorDeVenta(cod_venta);
    const rev = await this.revisiones.estado(cod_venta);
    return {
      ...venta[0], items, devoluciones, pagoQr: cuentas.get(cod_venta) ?? null, revisadoPor,
      revisionPendiente: rev?.estado === 'P',
    };
  }

  /** Nombre del revisor, leído de la descripción de auditoría de la venta. */
  private async revisorDeVenta(cod_venta: string): Promise<string | null> {
    // Preventas con revisión pendiente / firmada (bloque 19)
    const rev = await this.revisiones.estado(cod_venta);
    if (rev) return rev.estado === 'R' ? rev.revisor ?? 'Revisor' : null;
    if (!(await this.auditoria.tablaDisponible())) return null;
    const r: { d: string }[] = await this.dataSource.query(`
      SELECT TOP 1 DESCRIPCION as d FROM SISTEMA_AUDITORIA
      WHERE MODULO = 'VENTA' AND DOCUMENTO = @0
        AND (ACCION IN ('PREVENTA', 'CREAR', 'REVISAR'))
        AND DESCRIPCION LIKE '%' + @1 + '%'
      ORDER BY ID_AUD DESC
    `, [cod_venta, MARCA_REVISION]);
    if (!r[0]) return null;
    const m = r[0].d.split(MARCA_REVISION)[1];
    return m ? m.split(' -')[0].trim() : null;
  }

  // ─────────────────────────────────────────
  // Revisión de una venta: un usuario con rol Revisor revisa físicamente los
  // productos y firma con su contraseña. Puede ser antes o después de que el
  // cajero la confirme. No hay tabla: queda en la descripción de auditoría de
  // la venta ("-revisado por: …"). El vendedor no puede revisar su propia venta.
  // ─────────────────────────────────────────
  async revisar(
    cod_venta: string, dto: RevisarVentaDto, cod_emp: string, cod_usu: string,
    origen: OrigenRevision = 'PREVENTA',
  ) {
    const filas: { codUsu: string; estado: string; codEmp: string }[] = await this.dataSource.query(`
      SELECT v.COD_USU as codUsu, v.ESTADO as estado, ue.COD_EMP as codEmp
      FROM VENTA v
      INNER JOIN USUARIO u ON u.COD_USU = v.COD_USU
      INNER JOIN SUCURSAL ue ON ue.COD_SUC = u.COD_SUC
      WHERE v.COD_VENTA = @0
    `, [cod_venta]);
    const venta = filas[0];
    if (!venta || venta.codEmp !== cod_emp) throw new NotFoundException(`Venta ${cod_venta} no encontrada`);
    if (venta.estado === 'A') throw new BadRequestException('La venta está anulada: no se puede revisar.');
    if (dto.cod_usu_revisor === venta.codUsu) {
      throw new BadRequestException('El vendedor que hizo la venta no puede revisarla.');
    }
    if (await this.revisorDeVenta(cod_venta)) {
      throw new BadRequestException('Esta venta ya fue revisada.');
    }

    const revisor = await this.usuarios.verificarFirma(
      dto.cod_usu_revisor, dto.password_revisor, cod_emp, this.usuarios.rolRevisor,
    );
    const nombre = revisor.nombreCompleto || revisor.alias;

    // Preventa con revisión pendiente: se cierra y recién se sube su registro a Auditoría
    const rev = await this.revisiones.estado(cod_venta);
    if (rev) {
      if (rev.estado !== 'P') throw new BadRequestException('Esta venta ya fue revisada.');
      const qr = this.dataSource.createQueryRunner();
      await qr.connect();
      await qr.startTransaction();
      try {
        const registro = await this.revisiones.cerrar(qr, cod_venta, 'R', { cod_usu: revisor.cod_usu, origen });
        if (!registro) throw new BadRequestException('Esta venta ya fue revisada.');
        const despues = (registro.despues && typeof registro.despues === 'object' ? registro.despues : {}) as Record<string, unknown>;
        await this.auditoria.registrar({
          ...registro,
          descripcion: `${registro.descripcion} ${MARCA_REVISION} ${nombre}`,
          despues: {
            ...despues,
            revision: {
              revisor: revisor.cod_usu, nombre,
              desde: origen === 'REVISIONES' ? 'Revisiones pendientes' : 'PC de la preventa',
              estadoVenta: venta.estado,
            },
          },
        }, qr);
        await qr.commitTransaction();
      } catch (e) {
        await qr.rollbackTransaction();
        throw e;
      } finally {
        await qr.release();
      }
      return { cod_venta, revisor: nombre, message: `Venta revisada por ${nombre}` };
    }

    const resultado = await this.auditoria.completarDescripcion(
      'VENTA', cod_venta, ACCIONES_ALTA_VENTA, ` ${MARCA_REVISION} ${nombre}`, MARCA_REVISION,
    );
    if (resultado === 'ya') throw new BadRequestException('Esta venta ya fue revisada.');
    if (resultado === 'sin-registro') {
      // Venta anterior a la auditoría: se deja un registro propio de la revisión
      await this.auditoria.registrarSeguro({
        cod_usu, modulo: 'VENTA', accion: 'REVISAR', documento: cod_venta,
        descripcion: `Venta ${cod_venta} ${MARCA_REVISION} ${nombre}`,
        despues: { revisor: revisor.cod_usu },
      });
    }
    return { cod_venta, revisor: nombre, message: `Venta revisada por ${nombre}` };
  }

  // ─────────────────────────────────────────
  // Confirmar venta pendiente
  // ─────────────────────────────────────────
  async confirmar(cod_venta: string, items: { id_fab: number; precio_venta: number }[], cod_emp: string, cod_usu: string) {
    const venta = await this.findOne(cod_venta, cod_emp);

    if (venta.estado !== 'P') {
      throw new BadRequestException('La venta no está pendiente de confirmación.');
    }

    if (!Array.isArray(items) || items.length === 0) {
      throw new BadRequestException('La venta debe tener al menos un producto.');
    }

    const precios = new Map(items.map(item => [Number(item.id_fab), Number(item.precio_venta)]));

    // Solo los precios que el cajero cambia deben ser enteros y no bajar del Mayor
    // (una preventa antigua puede tener decimales y se confirma tal cual).
    const cambiados = venta.items
      .filter((it: any) => precios.has(Number(it.idFab)) && precios.get(Number(it.idFab)) !== Number(it.precioVenta))
      .map((it: any) => ({ id_fab: Number(it.idFab), precio: precios.get(Number(it.idFab))! }));
    await validarPreciosMinimos(this.dataSource, cod_emp, cambiados, Number(venta.descuento) || 0);

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      for (const item of venta.items) {
        if (!precios.has(Number(item.idFab))) continue;
        const precio = precios.get(Number(item.idFab))!;
        if (!Number.isFinite(precio) || precio < 0) {
          throw new BadRequestException(`Precio inválido para ID_FAB ${item.idFab}.`);
        }

        await queryRunner.query(`
          UPDATE DET_VENTA
          SET PRECIO_VENTA = @0, DOLAR = @0
          WHERE COD_VENTA = @1 AND ID_FAB = @2
        `, [precio, cod_venta, item.idFab]);
      }

      const total = venta.items.reduce((sum, item) => {
        const precio = precios.has(Number(item.idFab))
          ? precios.get(Number(item.idFab))!
          : Number(item.precioVenta);
        return sum + precio * Number(item.cantidad);
      }, 0);

      await queryRunner.query(`
        UPDATE VENTA
        SET TOTAL = @0, TOTAL_INI = @0, ESTADO = 'C'
        WHERE COD_VENTA = @1 AND ESTADO = 'P'
      `, [total, cod_venta]);

      await this.auditoria.registrar({
        cod_usu, modulo: 'VENTA', accion: 'CONFIRMAR', documento: cod_venta,
        descripcion: `Confirmó la venta ${cod_venta}: total Bs ${Number(venta.totalOriginal ?? venta.total).toFixed(2)} → Bs ${total.toFixed(2)}`,
        antes: {
          total: Number(venta.totalOriginal ?? venta.total),
          precios: venta.items.map((it: any) => ({ id_fab: Number(it.idFab), precio: Number(it.precioVenta) })),
        },
        despues: {
          total,
          precios: venta.items.map((it: any) => ({
            id_fab: Number(it.idFab),
            precio: precios.has(Number(it.idFab)) ? precios.get(Number(it.idFab)) : Number(it.precioVenta),
          })),
        },
      }, queryRunner);

      await queryRunner.commitTransaction();
      return {
        cod_venta,
        total,
        message: 'Venta confirmada correctamente',
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  // ─────────────────────────────────────────
  // Anular venta
  // ─────────────────────────────────────────
  // Anula la venta y devuelve el stock:
  //  - lo que venía del stock propio de MOTOR ZONE vuelve a MOTOR ZONE;
  //  - lo que había salido de una salida a venta (traspaso firmado desde un
  //    almacén de la tienda) vuelve a ese almacén de origen.
  // Solo se repone lo que no se devolvió antes por una devolución de venta.
  async anular(cod_venta: string, cod_usu: string, cod_emp: string) {
    const venta = await this.findOne(cod_venta, cod_emp);

    if (venta.estado === 'A') {
      throw new BadRequestException('La venta ya está anulada');
    }

    // Cantidad vigente por producto (vendido menos lo ya devuelto)
    const items: { id_fab: number; cod_fab: string; cantidad: number }[] = venta.items
      .map((it: { idFab: number; codFab: string; cantidad: number }) => ({
        id_fab: Number(it.idFab),
        cod_fab: String(it.codFab ?? ''),
        cantidad: Number(it.cantidad),
      }))
      .filter((it: { cantidad: number }) => it.cantidad > 0);

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // 1. Marcar anulada (solo si sigue sin anular: evita anular dos veces a la vez)
      const marcada: { codVenta: string }[] = await queryRunner.query(
        `
        UPDATE VENTA SET ESTADO = 'A'
        OUTPUT INSERTED.COD_VENTA AS codVenta
        WHERE COD_VENTA = @0 AND ESTADO <> 'A'
      `,
        [cod_venta],
      );
      if (marcada.length === 0) {
        throw new BadRequestException('La venta ya está anulada');
      }

      // 2. Reponer todo en MOTOR ZONE (de ahí se descontó al vender)
      for (const item of items) {
        const existe = await queryRunner.query(
          `SELECT 1 as ok FROM SUC_PRO_PROV WHERE ID_FAB = @0 AND COD_SUC = @1`,
          [item.id_fab, COD_SUC_MOTORZONE],
        );
        if (existe.length > 0) {
          await queryRunner.query(
            `UPDATE SUC_PRO_PROV SET CANTIDAD = CANTIDAD + @0 WHERE ID_FAB = @1 AND COD_SUC = @2`,
            [item.cantidad, item.id_fab, COD_SUC_MOTORZONE],
          );
        } else {
          await queryRunner.query(
            `
            INSERT INTO SUC_PRO_PROV (COD_SUC, COD_FAB, CANTIDAD, STOCK_MIN, cantidad_virtual, ID_FAB)
            VALUES (@0, @1, @2, 0, 0, @3)
          `,
            [COD_SUC_MOTORZONE, item.cod_fab, item.cantidad, item.id_fab],
          );
        }
      }

      // Las ventas no se enlazan con las salidas de almacén: lo anulado queda
      // en MOTOR ZONE. Si el vendedor lo regresa al almacén, el encargado
      // registra la devolución de esa salida (con doble firma).

      // Si esperaba revisión: sale de Revisiones pendientes (el vendedor queda libre)
      // y se sube el registro de la preventa que estaba en espera
      const registroPreventa = await this.revisiones.cerrar(queryRunner, cod_venta, 'X');
      if (registroPreventa) {
        await this.auditoria.registrar({
          ...registroPreventa,
          descripcion: `${registroPreventa.descripcion} (anulada antes de la revisión)`,
        }, queryRunner);
      }

      await this.auditoria.registrar({
        cod_usu, modulo: 'VENTA', accion: 'ANULAR', documento: cod_venta,
        descripcion: `Anuló la venta ${cod_venta} (Bs ${Number(venta.total).toFixed(2)})`,
        antes: { estado: venta.estado, total: Number(venta.total) },
        despues: {
          estado: 'A',
          repuestoEnMotorZone: items.map((it) => ({ id_fab: it.id_fab, cantidad: it.cantidad })),
        },
      }, queryRunner);

      await queryRunner.commitTransaction();

      const total = items.reduce((s, it) => s + it.cantidad, 0);
      return {
        message: `Venta ${cod_venta} anulada correctamente`,
        unidadesMotorZone: total,
      };
    } catch (err) {
      await queryRunner.rollbackTransaction();
      throw err;
    } finally {
      await queryRunner.release();
    }
  }

  async getTipoCambioVigente() {
    const result = await this.dataSource.query(`
        SELECT TOP 1
        FECHA as fecha,
        TIPO_CAMBIO as tipoCambio,
        cOD_USU as codUsu
        FROM CAMBIO_DOLAR
        ORDER BY FECHA DESC
    `);

    if (result.length === 0) {
        throw new NotFoundException('No hay tipo de cambio registrado');
    }

    return result[0];
    }

    async registrarTipoCambio(tipoCambio: number, cod_usu: string) {
    const fecha = new Date();

    const existe = await this.dataSource.query(`
        SELECT TOP 1 FECHA FROM CAMBIO_DOLAR
        WHERE CAST(FECHA AS DATE) = CAST(@0 AS DATE)
    `, [fecha]);

    if (existe.length > 0) {
        throw new BadRequestException('Ya existe un tipo de cambio registrado para hoy');
    }

    const anterior = await this.dataSource.query(`SELECT TOP 1 TIPO_CAMBIO as tc FROM CAMBIO_DOLAR ORDER BY FECHA DESC`);
    await this.dataSource.query(`
        INSERT INTO CAMBIO_DOLAR (FECHA, TIPO_CAMBIO, cOD_USU)
        VALUES (@0, @1, @2)
    `, [fecha, tipoCambio, cod_usu]);
    await this.auditoria.registrarSeguro({
      cod_usu, modulo: 'TIPO_CAMBIO', accion: 'OFICIAL',
      descripcion: `Tipo de cambio oficial: ${anterior[0]?.tc ?? '—'} → ${tipoCambio}`,
      antes: anterior[0] ? { tipoCambio: Number(anterior[0].tc) } : null,
      despues: { tipoCambio },
    });

    return {
        fecha,
        tipoCambio,
        message: 'Tipo de cambio registrado correctamente',
    };
    }
  async getDolarParaleloVigente(cod_emp: string) {
    const result = await this.dataSource.query(`
      SELECT TOP 1
        FECHA        as fecha,
        TIPO_CAMBIO  as tipoCambio,
        COD_EMP      as codEmp,
        COD_USU      as codUsu
      FROM CAMBIO_DOLAR_PARALELO
      WHERE COD_EMP = @0
      ORDER BY FECHA DESC
    `, [cod_emp]);

    if (result.length === 0) {
      throw new NotFoundException('No hay tipo de cambio paralelo registrado');
    }

    return result[0];
  }

  async registrarDolarParalelo(tipoCambio: number, cod_usu: string, cod_emp: string) {
    const hoy = new Date();
    const fechaDia = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());

    const existe = await this.dataSource.query(`
      SELECT TOP 1 FECHA FROM CAMBIO_DOLAR_PARALELO
      WHERE CAST(FECHA AS DATE) = CAST(@0 AS DATE)
      AND COD_EMP = @1
    `, [fechaDia, cod_emp]);

    const anteriorPar = await this.dataSource.query(
      `SELECT TOP 1 TIPO_CAMBIO as tc FROM CAMBIO_DOLAR_PARALELO WHERE COD_EMP = @0 ORDER BY FECHA DESC, FECHA_INGRESO DESC`, [cod_emp],
    );
    await this.auditoria.registrarSeguro({
      cod_usu, modulo: 'TIPO_CAMBIO', accion: 'PARALELO',
      descripcion: `Dólar paralelo: ${anteriorPar[0]?.tc ?? '—'} → ${tipoCambio}`,
      antes: anteriorPar[0] ? { tipoCambio: Number(anteriorPar[0].tc) } : null,
      despues: { tipoCambio },
    });

    if (existe.length > 0) {
      await this.dataSource.query(`
        UPDATE CAMBIO_DOLAR_PARALELO
        SET TIPO_CAMBIO = @0, FECHA_INGRESO = @1, COD_USU = @2
        WHERE CAST(FECHA AS DATE) = CAST(@3 AS DATE)
        AND COD_EMP = @4
      `, [tipoCambio, hoy, cod_usu, fechaDia, cod_emp]);

      return {
        fecha: fechaDia,
        tipoCambio,
        message: 'Tipo de cambio paralelo actualizado correctamente',
      };
    }

    await this.dataSource.query(`
      INSERT INTO CAMBIO_DOLAR_PARALELO (FECHA, FECHA_INGRESO, TIPO_CAMBIO, COD_EMP, COD_USU)
      VALUES (@0, @1, @2, @3, @4)
    `, [fechaDia, hoy, tipoCambio, cod_emp, cod_usu]);

    return {
      fecha: fechaDia,
      tipoCambio,
      message: 'Tipo de cambio paralelo registrado correctamente',
    };
  }
}