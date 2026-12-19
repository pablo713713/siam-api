import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Cliente } from './entities/cliente.entity';
import { ClienteExtension } from './entities/cliente-extension.entity';
import { UpdateClienteExtensionDto } from './dto/update-cliente-extension.dto';
import { calcularCupo } from '../creditos/credito-cupo';
import { CreateClienteDto } from './dto/create-cliente.dto';
import { UpdateClienteDto } from './dto/update-cliente.dto';
import { AuditoriaService } from '../auditoria/auditoria.service';

@Injectable()
export class ClientesService {
  constructor(
    @InjectRepository(Cliente)
    private readonly clienteRepository: Repository<Cliente>,
    @InjectRepository(ClienteExtension)
    private readonly extensionRepository: Repository<ClienteExtension>,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Calificaciones de cliente (CLIENTE_CONSIGNACION) para el alta. */
  async getCalificaciones() {
    return this.clienteRepository.manager.query(`
      SELECT codigo, Tipo_cliente as tipoCliente, consignacion, Calificacion as calificacion, tiempo
      FROM CLIENTE_CONSIGNACION
      ORDER BY codigo
    `);
  }

  /**
   * Alta de cliente. Queda en la sucursal del usuario que lo registra (eso
   * define su empresa). Los campos legacy obligatorios que no se piden toman
   * los mismos valores por defecto que usa la BD ('NINGUNO', '0').
   */
  async create(dto: CreateClienteDto, cod_usu: string, cod_emp: string) {
    const manager = this.clienteRepository.manager;
    const suc: { codSuc: string }[] = await manager.query(`
      SELECT u.COD_SUC as codSuc FROM USUARIO u
      INNER JOIN SUCURSAL s ON s.COD_SUC = u.COD_SUC
      WHERE u.COD_USU = @0 AND s.COD_EMP = @1
    `, [cod_usu, cod_emp]);
    if (!suc.length) throw new BadRequestException('Su usuario no tiene una sucursal válida para registrar clientes.');

    const doc = (dto.num_ci_nit ?? '').trim();
    if (doc && doc !== '0') {
      const dup = await manager.query(`
        SELECT TOP 1 c.cod_cli as codCli, c.NOM_CLI as nom, c.APE_CLI as ape
        FROM CLIENTE c INNER JOIN SUCURSAL s ON s.COD_SUC = c.COD_SUC
        WHERE LTRIM(RTRIM(c.NUM_CI_NIT)) = @0 AND s.COD_EMP = @1 AND c.baja = '0'
      `, [doc, cod_emp]);
      if (dup.length) {
        throw new ConflictException(`Ya existe un cliente con CI/NIT ${doc}: ${dup[0].nom} ${dup[0].ape} (código ${dup[0].codCli}).`);
      }
    }

    const codigo = dto.codigo?.trim() || '0';
    const calif = await manager.query(`SELECT 1 as ok FROM CLIENTE_CONSIGNACION WHERE codigo = @0`, [codigo]);
    if (!calif.length) throw new BadRequestException(`La calificación ${codigo} no existe.`);

    const n = (v: string | undefined) => (v && v.trim() ? v.trim() : 'NINGUNO');
    const qr = this.clienteRepository.manager.connection.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      const ins: { codCli: number }[] = await qr.query(`
        INSERT INTO CLIENTE (
          NOM_CLI, APE_CLI, COD_SUC, FONO, FECHA_INGRESO,
          NUM_CI_NIT, CI_NIT, RAZON_SOCIAL, TEL_DOM, CEL, DOMICILIO,
          NOM_COLAB, AP_COLAB, codigo, celular, email, ciudad, baja
        )
        OUTPUT INSERTED.cod_cli AS codCli
        VALUES (@0, @1, @2, @3, GETDATE(), @4, @5, @6, @7, @8, @9, 'NINGUNO', 'NINGUNO', @10, @11, @12, @13, '0')
      `, [
        dto.nom_cli.toUpperCase(), dto.ape_cli.toUpperCase(), suc[0].codSuc, dto.telefono?.trim() || '0',
        doc || '0', dto.tipo_doc ?? (doc ? 'CI' : 'NIN'),
        (dto.razon_social?.trim() || `${dto.nom_cli} ${dto.ape_cli}`).toUpperCase(),
        n(dto.telefono), n(dto.celular), n(dto.domicilio),
        codigo, dto.celular?.trim() || null, dto.email?.trim() || null, dto.ciudad?.trim() || null,
      ]);
      const cod_cli = Number(ins[0].codCli);

      if (dto.limite_credito !== undefined || dto.acepta_devoluciones !== undefined) {
        await qr.query(`
          INSERT INTO CLIENTE_EXTENSION (cod_cli, acepta_devoluciones, limite_credito, nivel_fidelidad, createdAt, updatedAt)
          VALUES (@0, @1, @2, 0, GETDATE(), GETDATE())
        `, [cod_cli, dto.acepta_devoluciones ?? true, dto.limite_credito ?? null]);
      }

      await this.auditoria.registrar({
        cod_usu, modulo: 'CLIENTE', accion: 'CREAR', documento: String(cod_cli),
        descripcion: `Registró al cliente ${dto.nom_cli} ${dto.ape_cli} (código ${cod_cli})`,
        despues: { cod_cli, ...dto },
      }, qr);

      await qr.commitTransaction();
      return { cod_cli, message: 'Cliente registrado correctamente' };
    } catch (err) {
      await qr.rollbackTransaction();
      throw err;
    } finally {
      await qr.release();
    }
  }

  /** 404 si el cliente no existe o pertenece a otra empresa (no revela cuál de las dos). */
  private async asegurarClienteDeEmpresa(cod_cli: number, cod_emp: string): Promise<void> {
    const filas: unknown[] = await this.clienteRepository.manager.query(`
      SELECT 1 as ok
      FROM CLIENTE c
      INNER JOIN SUCURSAL s ON s.COD_SUC = c.COD_SUC
      WHERE c.cod_cli = @0 AND s.COD_EMP = @1
    `, [cod_cli, cod_emp]);
    if (filas.length === 0) {
      throw new NotFoundException(`Cliente ${cod_cli} no encontrado`);
    }
  }

  /**
   * Editar los datos del cliente (Administrador). Solo cambia los campos que
   * llegan; los vacíos guardan los mismos valores por defecto que el alta
   * ('NINGUNO' / '0'). El CI/NIT no puede repetirse entre clientes activos.
   */
  async update(cod_cli: number, dto: UpdateClienteDto, cod_emp: string, cod_usu: string) {
    await this.asegurarClienteDeEmpresa(cod_cli, cod_emp);
    const manager = this.clienteRepository.manager;

    if (dto.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dto.email)) {
      throw new BadRequestException('El correo no es válido');
    }

    const actual = await manager.query<Record<string, string | null>[]>(`
      SELECT NOM_CLI as nom_cli, APE_CLI as ape_cli, RAZON_SOCIAL as razon_social, CI_NIT as tipo_doc,
             NUM_CI_NIT as num_ci_nit, TEL_DOM as telefono, celular as celular, DOMICILIO as domicilio,
             email as email, ciudad as ciudad, codigo as codigo
      FROM CLIENTE WHERE cod_cli = @0
    `, [cod_cli]);
    const antes = actual[0];

    const doc = dto.num_ci_nit?.trim();
    if (doc && doc !== '0') {
      const dup = await manager.query<{ codCli: number; nom: string; ape: string }[]>(`
        SELECT TOP 1 c.cod_cli as codCli, c.NOM_CLI as nom, c.APE_CLI as ape
        FROM CLIENTE c INNER JOIN SUCURSAL s ON s.COD_SUC = c.COD_SUC
        WHERE LTRIM(RTRIM(c.NUM_CI_NIT)) = @0 AND s.COD_EMP = @1 AND c.baja = '0' AND c.cod_cli <> @2
      `, [doc, cod_emp, cod_cli]);
      if (dup.length) {
        throw new ConflictException(`Ya existe un cliente con CI/NIT ${doc}: ${dup[0].nom} ${dup[0].ape} (código ${dup[0].codCli}).`);
      }
    }
    if (dto.codigo !== undefined) {
      const calif = await manager.query<{ ok: number }[]>(`SELECT 1 as ok FROM CLIENTE_CONSIGNACION WHERE codigo = @0`, [dto.codigo.trim() || '0']);
      if (!calif.length) throw new BadRequestException(`La calificación ${dto.codigo} no existe.`);
    }

    const n = (v: string) => (v.trim() ? v.trim() : 'NINGUNO');
    const sets: string[] = [];
    const params: unknown[] = [cod_cli];
    const poner = (columna: string, valor: unknown) => {
      params.push(valor);
      sets.push(`${columna} = @${params.length - 1}`);
    };
    if (dto.nom_cli !== undefined) poner('NOM_CLI', dto.nom_cli.toUpperCase());
    if (dto.ape_cli !== undefined) poner('APE_CLI', dto.ape_cli.toUpperCase());
    if (dto.razon_social !== undefined) {
      const nom = (dto.nom_cli ?? antes.nom_cli ?? '').trim();
      const ape = (dto.ape_cli ?? antes.ape_cli ?? '').trim();
      poner('RAZON_SOCIAL', (dto.razon_social.trim() || `${nom} ${ape}`).toUpperCase());
    }
    if (dto.num_ci_nit !== undefined) poner('NUM_CI_NIT', doc || '0');
    if (dto.tipo_doc !== undefined) poner('CI_NIT', dto.tipo_doc);
    else if (dto.num_ci_nit !== undefined && !doc) poner('CI_NIT', 'NIN');
    if (dto.telefono !== undefined) { poner('TEL_DOM', n(dto.telefono)); poner('FONO', dto.telefono.trim() || '0'); }
    if (dto.celular !== undefined) { poner('CEL', n(dto.celular)); poner('celular', dto.celular.trim() || null); }
    if (dto.domicilio !== undefined) poner('DOMICILIO', n(dto.domicilio));
    if (dto.email !== undefined) poner('email', dto.email.trim() || null);
    if (dto.ciudad !== undefined) poner('ciudad', dto.ciudad.trim() || null);
    if (dto.codigo !== undefined) poner('codigo', dto.codigo.trim() || '0');

    if (!sets.length) return { cod_cli, message: 'No hay cambios para guardar' };

    const qr = manager.connection.createQueryRunner();
    await qr.connect();
    await qr.startTransaction();
    try {
      await qr.query(`UPDATE CLIENTE SET ${sets.join(', ')} WHERE cod_cli = @0`, params);
      await this.auditoria.registrar({
        cod_usu, modulo: 'CLIENTE', accion: 'EDITAR', documento: String(cod_cli),
        descripcion: `Editó los datos del cliente ${(antes.nom_cli ?? '').trim()} ${(antes.ape_cli ?? '').trim()} (código ${cod_cli})`,
        antes, despues: { ...dto },
      }, qr);
      await qr.commitTransaction();
      return { cod_cli, message: 'Datos del cliente actualizados' };
    } catch (err) {
      await qr.rollbackTransaction();
      throw err;
    } finally {
      await qr.release();
    }
  }

  async getPerfil(cod_cli: number, cod_emp: string) {
    await this.asegurarClienteDeEmpresa(cod_cli, cod_emp);
    const resultado = await this.clienteRepository.manager.query(`
      SELECT
        c.cod_cli            as codCli,
        c.NOM_CLI            as nomCli,
        c.APE_CLI            as apeCli,
        c.RAZON_SOCIAL       as razonSocial,
        c.NUM_CI_NIT         as numCiNit,
        c.CI_NIT             as tipoDocumento,
        c.TEL_DOM            as telDom,
        c.CEL                as cel,
        c.celular            as celular2,
        c.DOMICILIO          as domicilio,
        c.DIRECCION_TIENDA   as direccionTienda,
        c.FONO               as fono,
        c.email              as email,
        c.ciudad             as ciudad,
        c.FECHA_INGRESO      as fechaIngreso,
        c.ANTECEDENTE        as antecedente,
        c.DESCUENTO          as descuento,
        c.CREDITO_MAXIMO     as creditoMaximo,
        c.NOM_COLAB          as nomColab,
        c.AP_COLAB           as apColab,
        c.codigo             as codigoCalificacion,
        c.baja               as baja,
        cc.Tipo_cliente      as tipoCliente,
        cc.consignacion      as condicionCredito,
        cc.Calificacion      as calificacion,
        cc.tiempo            as tiempoCredito,
        CASE WHEN ISNULL(c.CREDITO_MAXIMO, 0) > 0 THEN 1 ELSE 0 END as puedeCredito
      FROM CLIENTE c
      LEFT JOIN CLIENTE_CONSIGNACION cc ON cc.codigo = c.codigo
      WHERE c.cod_cli = @0
    `, [cod_cli]);

    if (!resultado.length) {
      throw new NotFoundException(`Cliente ${cod_cli} no encontrado`);
    }

    const cliente = resultado[0];

    const extension = await this.extensionRepository.findOne({
      where: { cod_cli },
    });

    // Límite efectivo, deuda y margen disponible
    const credito = await calcularCupo(this.clienteRepository.manager, cod_cli);

    return {
      ...cliente,
      puedeCredito: credito?.habilitado ? 1 : 0,
      credito,
      activo: cliente.baja === '0',
      // Sin perfil extendido el cliente acepta devoluciones (mismo valor por
      // defecto que CLIENTE_EXTENSION.acepta_devoluciones en la base)
      extension: extension ?? {
        acepta_devoluciones: true,
        limite_credito: null,
        nivel_fidelidad: 0,
        observaciones: null,
      },
    };
  }

  async updateExtension(cod_cli: number, dto: UpdateClienteExtensionDto, cod_emp: string, cod_usu: string) {
    await this.asegurarClienteDeEmpresa(cod_cli, cod_emp);
    const cliente = await this.clienteRepository.findOne({
      where: { cod_cli },
    });

    if (!cliente) {
      throw new NotFoundException(`Cliente ${cod_cli} no encontrado`);
    }

    // Habilitar / quitar el crédito: el tope se guarda en el perfil y también en
    // CLIENTE.CREDITO_MAXIMO (el que usa el sistema anterior), para que los dos
    // digan lo mismo. Sin crédito, ambos quedan en 0.
    const { credito_habilitado, ...datos } = dto;
    let creditoMaximo: number | null = null;
    if (credito_habilitado !== undefined) {
      if (credito_habilitado) {
        if (!(Number(datos.limite_credito) > 0)) {
          throw new BadRequestException('Para habilitar el crédito indique el tope de crédito (mayor a 0).');
        }
        creditoMaximo = Math.round(Number(datos.limite_credito) * 100) / 100;
      } else {
        creditoMaximo = 0;
      }
      datos.limite_credito = creditoMaximo;
    }
    let maximoAntes = 0;
    if (creditoMaximo !== null) {
      const filas: { m: number | null }[] = await this.clienteRepository.manager.query(
        `SELECT CREDITO_MAXIMO as m FROM CLIENTE WHERE cod_cli = @0`, [cod_cli],
      );
      maximoAntes = Number(filas[0]?.m ?? 0);
    }

    let extension = await this.extensionRepository.findOne({
      where: { cod_cli },
    });

    const campos = ['acepta_devoluciones', 'limite_credito', 'nivel_fidelidad', 'observaciones'] as const;
    const antes = extension
      ? Object.fromEntries(campos.map((c) => [c, extension![c] ?? null]))
      : null;

    if (extension) {
      Object.assign(extension, datos);
    } else {
      extension = this.extensionRepository.create({ cod_cli, ...datos });
    }

    const guardada = await this.clienteRepository.manager.transaction(async (m) => {
      const g = await m.save(extension);
      if (creditoMaximo !== null) {
        await m.query(`UPDATE CLIENTE SET CREDITO_MAXIMO = @0 WHERE cod_cli = @1`, [creditoMaximo, cod_cli]);
      }
      return g;
    });

    const textoCredito = credito_habilitado === undefined
      ? (dto.limite_credito !== undefined ? ` (límite de crédito: ${dto.limite_credito || 'del sistema anterior'})` : '')
      : credito_habilitado ? ` (crédito habilitado, tope Bs ${creditoMaximo})` : ' (crédito deshabilitado)';
    await this.auditoria.registrarSeguro({
      cod_usu, modulo: 'CLIENTE', accion: 'EDITAR', documento: String(cod_cli),
      descripcion: `Editó la configuración del cliente ${cod_cli}${textoCredito}`,
      antes: antes ? { ...antes, ...(creditoMaximo !== null ? { credito_maximo: maximoAntes } : {}) } : antes,
      despues: {
        ...Object.fromEntries(campos.map((c) => [c, guardada[c] ?? null])),
        ...(creditoMaximo !== null ? { credito_maximo: creditoMaximo } : {}),
      },
    });
    return guardada;
  }

  /**
   * Volumen de consumo del cliente mes a mes (contado + crédito, menos
   * devoluciones), calculado en el momento desde las ventas y créditos.
   * meses = 0: desde su primera compra (máximo 60 meses).
   */
  async getConsumo(cod_cli: number, cod_emp: string, meses = 12) {
    await this.asegurarClienteDeEmpresa(cod_cli, cod_emp);
    const db = this.clienteRepository.manager;

    const rango: { primera: Date | null; ultima: Date | null }[] = await db.query(`
      SELECT MIN(f) as primera, MAX(f) as ultima FROM (
        SELECT v.FECHA as f FROM VENTA v WHERE v.COD_CLI = @0 AND v.ESTADO IN ('C', 'D')
        UNION ALL
        SELECT c.FEC_INICIO FROM CREDITO c WHERE c.COD_CLI = @0
      ) x
    `, [cod_cli]);
    const primera = rango[0]?.primera ? new Date(rango[0].primera) : null;
    const ultima = rango[0]?.ultima ? new Date(rango[0].ultima) : null;

    const hoy = new Date();
    const finMes = new Date(hoy.getFullYear(), hoy.getMonth(), 1);
    let n = meses > 0 ? Math.min(meses, 60) : 12;
    if (meses === 0 && primera) {
      n = Math.min(60, (finMes.getFullYear() - primera.getFullYear()) * 12 + finMes.getMonth() - primera.getMonth() + 1);
    }
    n = Math.max(1, n);
    const desde = new Date(finMes.getFullYear(), finMes.getMonth() - (n - 1), 1);

    type Fila = { y: number; m: number; total: number; n?: number; unidades?: number };
    const porMes = async (sql: string): Promise<Fila[]> => db.query(sql, [cod_cli, desde]);
    const [contado, devContado, credito, devCredito, uniContado, uniCredito] = await Promise.all([
      porMes(`SELECT YEAR(v.FECHA) y, MONTH(v.FECHA) m, SUM(v.TOTAL) total, COUNT(*) n
              FROM VENTA v WHERE v.COD_CLI = @0 AND v.ESTADO IN ('C', 'D') AND v.FECHA >= @1
              GROUP BY YEAR(v.FECHA), MONTH(v.FECHA)`),
      porMes(`SELECT YEAR(v.FECHA) y, MONTH(v.FECHA) m, SUM(dd.TOTAL) total, SUM(dd.CANTIDAD) unidades
              FROM DET_DEVOLUCION dd INNER JOIN VENTA v ON v.COD_VENTA = dd.COD_VENTA
              WHERE v.COD_CLI = @0 AND v.ESTADO IN ('C', 'D') AND v.FECHA >= @1
              GROUP BY YEAR(v.FECHA), MONTH(v.FECHA)`),
      porMes(`SELECT YEAR(c.FEC_INICIO) y, MONTH(c.FEC_INICIO) m, SUM(c.TOTAL) total, COUNT(*) n
              FROM CREDITO c WHERE c.COD_CLI = @0 AND c.FEC_INICIO >= @1
              GROUP BY YEAR(c.FEC_INICIO), MONTH(c.FEC_INICIO)`),
      porMes(`SELECT YEAR(c.FEC_INICIO) y, MONTH(c.FEC_INICIO) m, SUM(ddc.TOTAL) total, SUM(ddc.CANTIDAD) unidades
              FROM DET_DEVOLUCION_CREDITO ddc INNER JOIN CREDITO c ON c.COD_CRE = ddc.COD_CRE
              WHERE c.COD_CLI = @0 AND c.FEC_INICIO >= @1
              GROUP BY YEAR(c.FEC_INICIO), MONTH(c.FEC_INICIO)`),
      porMes(`SELECT YEAR(v.FECHA) y, MONTH(v.FECHA) m, SUM(dv.CANTIDAD) unidades, 0 total
              FROM DET_VENTA dv INNER JOIN VENTA v ON v.COD_VENTA = dv.COD_VENTA
              WHERE v.COD_CLI = @0 AND v.ESTADO IN ('C', 'D') AND v.FECHA >= @1
              GROUP BY YEAR(v.FECHA), MONTH(v.FECHA)`),
      porMes(`SELECT YEAR(c.FEC_INICIO) y, MONTH(c.FEC_INICIO) m, SUM(dc.CANTIDAD) unidades, 0 total
              FROM DET_CREDITO dc INNER JOIN CREDITO c ON c.COD_CRE = dc.COD_CRE
              WHERE c.COD_CLI = @0 AND c.FEC_INICIO >= @1
              GROUP BY YEAR(c.FEC_INICIO), MONTH(c.FEC_INICIO)`),
    ]);

    const buscar = (lista: Fila[], y: number, m: number) => lista.find((f) => Number(f.y) === y && Number(f.m) === m);
    const r2 = (x: number) => Math.round(x * 100) / 100;
    const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

    const serie = Array.from({ length: n }, (_, i) => {
      const d = new Date(desde.getFullYear(), desde.getMonth() + i, 1);
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      const cont = Number(buscar(contado, y, m)?.total ?? 0) - Number(buscar(devContado, y, m)?.total ?? 0);
      const cred = Number(buscar(credito, y, m)?.total ?? 0) - Number(buscar(devCredito, y, m)?.total ?? 0);
      const unidades =
        Number(buscar(uniContado, y, m)?.unidades ?? 0) - Number(buscar(devContado, y, m)?.unidades ?? 0) +
        Number(buscar(uniCredito, y, m)?.unidades ?? 0) - Number(buscar(devCredito, y, m)?.unidades ?? 0);
      return {
        periodo: `${y}-${String(m).padStart(2, '0')}`,
        etiqueta: `${MESES[m - 1]} ${String(y).slice(2)}`,
        contado: r2(Math.max(0, cont)),
        credito: r2(Math.max(0, cred)),
        total: r2(Math.max(0, cont) + Math.max(0, cred)),
        compras: Number(buscar(contado, y, m)?.n ?? 0) + Number(buscar(credito, y, m)?.n ?? 0),
        unidades: Math.max(0, unidades),
      };
    });

    const total = r2(serie.reduce((s, x) => s + x.total, 0));
    const compras = serie.reduce((s, x) => s + x.compras, 0);
    const mejor = serie.reduce((a, b) => (b.total > a.total ? b : a), serie[0]);
    return {
      cod_cli,
      desde: desde.toISOString().slice(0, 10),
      meses: n,
      serie,
      resumen: {
        total,
        compras,
        unidades: serie.reduce((s, x) => s + x.unidades, 0),
        promedioMensual: r2(total / n),
        ticketPromedio: compras ? r2(total / compras) : 0,
        mejorMes: mejor && mejor.total > 0 ? { etiqueta: mejor.etiqueta, total: mejor.total } : null,
        primeraCompra: primera ? primera.toISOString() : null,
        ultimaCompra: ultima ? ultima.toISOString() : null,
      },
    };
  }

  async getHistorialCompras(cod_cli: number, cod_emp: string) {
    await this.asegurarClienteDeEmpresa(cod_cli, cod_emp);
    const cliente = await this.clienteRepository.findOne({
      where: { cod_cli },
    });

    if (!cliente) {
      throw new NotFoundException(`Cliente ${cod_cli} no encontrado`);
    }

    const manager = this.clienteRepository.manager;

    const ventas = await manager
      .createQueryBuilder()
      .select([
        'v.COD_VENTA AS id',
        "'CONTADO' AS tipo",
        'v.FECHA AS fecha',
        'v.TOTAL AS monto',
        'v.ESTADO AS estado',
      ])
      .from('VENTA', 'v')
      .where('v.COD_CLI = :cod_cli', { cod_cli })
      .getRawMany();

    const creditos = await manager
      .createQueryBuilder()
      .select([
        'c.COD_CRE AS id',
        "'CREDITO' AS tipo",
        'c.FEC_INICIO AS fecha',
        'c.TOTAL AS monto',
        'c.ESTADO AS estado',
      ])
      .from('CREDITO', 'c')
      .where('c.COD_CLI = :cod_cli', { cod_cli })
      .getRawMany();

    const historial = [...ventas, ...creditos].sort(
      (a, b) => new Date(b.fecha).getTime() - new Date(a.fecha).getTime(),
    );

    return {
      cod_cli,
      razon_social: cliente.RAZON_SOCIAL,
      total_compras: historial.length,
      historial,
    };
  }

  async search(q: string, cod_emp: string, limit = 20) {
    const term = `%${q}%`;

    const clientes = await this.clienteRepository.manager.query(`
      SELECT TOP ${limit}
        c.cod_cli          as codCli,
        c.NOM_CLI          as nomCli,
        c.APE_CLI          as apeCli,
        c.RAZON_SOCIAL     as razonSocial,
        c.NUM_CI_NIT       as numCiNit,
        c.TEL_DOM          as telDom,
        c.CEL              as cel,
        c.DOMICILIO        as domicilio,
        ISNULL(NULLIF(ce.limite_credito, 0), ISNULL(c.CREDITO_MAXIMO, 0)) as creditoMaximo,
        c.codigo           as codigoCalificacion,
        cc.Tipo_cliente    as tipoCliente,
        cc.consignacion    as condicionCredito,
        cc.Calificacion    as calificacion,
        cc.tiempo          as tiempoCredito,
        -- límite efectivo: el del perfil y, si no está cargado, CREDITO_MAXIMO
        CASE WHEN ISNULL(NULLIF(ce.limite_credito, 0), ISNULL(c.CREDITO_MAXIMO, 0)) > 0 THEN 1 ELSE 0 END as puedeCredito
      FROM CLIENTE c
      INNER JOIN SUCURSAL s ON s.COD_SUC = c.COD_SUC
      LEFT JOIN CLIENTE_EXTENSION ce ON ce.cod_cli = c.cod_cli
      LEFT JOIN CLIENTE_CONSIGNACION cc ON cc.codigo = c.codigo
      WHERE c.baja = '0'
        AND s.COD_EMP = @1
        AND (
          c.NOM_CLI      LIKE @0 COLLATE SQL_Latin1_General_CP1_CI_AI OR
          c.APE_CLI      LIKE @0 COLLATE SQL_Latin1_General_CP1_CI_AI OR
          c.RAZON_SOCIAL LIKE @0 COLLATE SQL_Latin1_General_CP1_CI_AI OR
          c.NUM_CI_NIT   LIKE @0 COLLATE SQL_Latin1_General_CP1_CI_AI
        )
      ORDER BY c.NOM_CLI ASC
    `, [term, cod_emp]);

    return { data: clientes, total: clientes.length };
  }

async getOcasional(cod_emp: string) {
  const resultado = await this.clienteRepository.manager.query(`
    SELECT TOP 1
      c.cod_cli          as codCli,
      c.NOM_CLI          as nomCli,
      c.APE_CLI          as apeCli,
      c.RAZON_SOCIAL     as razonSocial,
      c.NUM_CI_NIT       as numCiNit,
      c.TEL_DOM          as telDom,
      c.CEL              as cel,
      c.DOMICILIO        as domicilio,
      c.CREDITO_MAXIMO   as creditoMaximo,
      c.codigo           as codigoCalificacion,
      cc.Tipo_cliente    as tipoCliente,
      cc.consignacion    as condicionCredito,
      cc.Calificacion    as calificacion,
      cc.tiempo          as tiempoCredito,
      CASE WHEN ISNULL(c.CREDITO_MAXIMO, 0) > 0 THEN 1 ELSE 0 END as puedeCredito
    FROM CLIENTE c
    INNER JOIN SUCURSAL s ON s.COD_SUC = c.COD_SUC
    LEFT JOIN CLIENTE_CONSIGNACION cc ON cc.codigo = c.codigo
    WHERE s.COD_EMP = @0
      AND (
        c.cod_cli = 1 OR
        LTRIM(RTRIM(ISNULL(c.NUM_CI_NIT, ''))) = '1191' OR
        UPPER(ISNULL(c.NOM_CLI, '')) LIKE '%OCASIONAL%' OR
        UPPER(ISNULL(c.APE_CLI, '')) LIKE '%OCASIONAL%' OR
        UPPER(ISNULL(c.RAZON_SOCIAL, '')) LIKE '%OCASIONAL%'
      )
    ORDER BY CASE WHEN c.cod_cli = 1 THEN 0 ELSE 1 END, c.cod_cli
  `, [cod_emp]);

  if (!resultado.length) {
    throw new NotFoundException(
      `No se encontró el cliente ocasional para la empresa ${cod_emp}.`,
    );
  }

  return resultado[0];
}
  async getDetalleCompra(cod_cli: number, cod_venta: string, cod_emp: string) {
    await this.asegurarClienteDeEmpresa(cod_cli, cod_emp);
    const manager = this.clienteRepository.manager;

    // Intentar primero como venta contado
    const venta = await manager.query(`
      SELECT
        v.COD_VENTA    as codVenta,
        v.FECHA        as fecha,
        v.TOTAL        as total,
        v.ESTADO       as estado,
        v.FACTURA      as factura,
        v.TIPO_VENTA   as tipoVenta,
        v.DESC_PROF    as descuento,
        v.OBS          as obs,
        'CONTADO'      as tipo
      FROM VENTA v
      WHERE v.COD_VENTA = @0 AND v.COD_CLI = @1
    `, [cod_venta, cod_cli]);

    // Si no es venta contado, buscar como crédito
    const credito = !venta.length ? await manager.query(`
      SELECT
        c.COD_CRE      as codVenta,
        c.FEC_INICIO   as fecha,
        c.TOTAL        as total,
        c.ESTADO       as estado,
        c.SALDO        as saldo,
        c.nro_pago     as nroPago,
        c.intervalo    as intervalo,
        c.FEC_FIN      as fechaFin,
        'CREDITO'      as tipo
      FROM CREDITO c
      WHERE c.COD_CRE = @0 AND c.COD_CLI = @1
    `, [cod_venta, cod_cli]) : [];

    const cabecera = venta[0] ?? credito[0];
    if (!cabecera) {
      throw new NotFoundException(`Compra ${cod_venta} no encontrada para el cliente ${cod_cli}`);
    }

    // Items según tipo
    const tabla = cabecera.tipo === 'CONTADO' ? 'DET_VENTA' : 'DET_CREDITO';
    const campoCod = cabecera.tipo === 'CONTADO' ? 'COD_VENTA' : 'COD_CRE';
    const campoPrecio = cabecera.tipo === 'CONTADO' ? 'PRECIO_VENTA' : 'PRECIO_CRE';

    const items = await manager.query(`
      SELECT
        d.ID_FAB           as idFab,
        d.COD_FAB          as codFab,
        d.CANTIDAD         as cantidad,
        d.${campoPrecio}   as precioVenta,
        d.CANTIDAD * d.${campoPrecio} as subtotal,
        p.DESC_PRO         as descPro,
        p.COD_PRO          as codPro,
        ma.NOM_MARCA       as marca
      FROM ${tabla} d
      INNER JOIN PROV_PRO pp ON pp.ID_FAB = d.ID_FAB
      INNER JOIN PRODUCTO p ON p.ID_PRO = pp.ID_PRO
      LEFT JOIN MODELO mo ON mo.COD_MODELO = p.COD_MOD
      LEFT JOIN MARCA ma ON ma.COD_MARCA = mo.COD_MARCA
      WHERE d.${campoCod} = @0
    `, [cod_venta]);

    return { ...cabecera, items };
  }
}