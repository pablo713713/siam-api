/* =============================================================================
   SIAM — Scripts de base de datos (BDSIAM)
   -----------------------------------------------------------------------------
   Archivo único con TODOS los scripts propios del sistema nuevo, en el orden
   en que deben ejecutarse. Cada bloque se puede ejecutar más de una vez sin
   error (solo crea lo que falta).

   Regla de oro del proyecto: las tablas nuevas llevan prefijo SISTEMA_ y las
   FK van solo desde las tablas nuevas hacia las legacy. Ningún script de este
   archivo modifica tablas legacy.

   Al agregar un script nuevo: añadirlo AL FINAL como un bloque numerado y
   anotarlo en el índice.

   Instalación en una base nueva (por ejemplo, la copia de producción):
     ejecutar este archivo completo de una sola vez, luego sql/admin_inicial.sql
     y por último sql/verificar_instalacion.sql. Ver "Instalar en una base nueva"
     en el README.

   Índice
     0. Tablas base de roles, almacenes asignados y perfil extendido de clientes
        (SISTEMA_ROLES, SISTEMA_USUARIO_ROL, SISTEMA_USUARIO_ALMACEN,
        CLIENTE_EXTENSION) + rol Administrador
     1. Roles para traspasos (Encargado de Almacen, Vendedor)
     2. SISTEMA_TRASPASO_AUTORIZACION (firma digital de traspasos)
     3. Ejemplo: asignar rol y almacén a un encargado (comentado)
     4. Tipo de traspaso DEVOLUCION (actualiza CK_STA_TIPO)
     5. SISTEMA_TRASPASO_DET (cantidades vendidas / devueltas por producto)
     6. SISTEMA_TRASPASO_VENTA (en qué venta o crédito salió cada producto)
     7. SISTEMA_PRODUCTO_AUDITORIA (creación y edición de productos)
     8. CANT_ANULADA en SISTEMA_TRASPASO_VENTA (anulación de ventas)
     9. SISTEMA_DEVOLUCION_REGISTRO (devoluciones firmadas y cambios de producto)
    10. SISTEMA_AUDITORIA (auditoría general: ventas, créditos, pagos, devoluciones,
        tipo de cambio, roles, almacenes, clientes y usuarios)
    11. Estados de las salidas: COMPLETADO / PARCIAL / DEVUELTO (sin seguimiento de venta)
    12. Roles Revisor y Cuenta QR + SISTEMA_PAGO_QR (pagos por QR de ventas y créditos)
    13. Rol Acceso al Kardex + SISTEMA_USUARIO_KARDEX (almacenes cuyo kardex ve cada usuario)
    14. SISTEMA_ALMACEN_CONFIG (kardex / traspaso interno / traspaso externo por almacén)
        + tipo de traspaso EXTERNO (actualiza CK_STA_TIPO)
    15. (Sin uso) Antes creaba los índices Full-Text; la búsqueda ya usa LIKE
    16. Rol "Registro de Productos" (pantalla para registrar productos nuevos)
    17. Rol "Créditos" (área de créditos, separada de Vendedor)
    18. Reportes de existencias: rol "Reportes" y reportes guardados
    19. Revisiones pendientes de las preventas
    20. Reporte de clasificación: período guardado en los reportes
    21. SISTEMA_VENTA_ALMACEN (de qué almacén salió cada venta hecha en SIAM)
    22. Reportes: "solo productos con existencia" y sucursal de ventas de la clasificación
   ============================================================================= */

/* =============================================================================
   0. Tablas base del sistema nuevo
   Estas cuatro tablas existían en la base de desarrollo pero no en ningún
   script: se crearon al inicio del proyecto. Van primero porque los bloques
   siguientes insertan roles y asignan almacenes. La definición es la misma que
   tiene hoy la base de desarrollo (mismas columnas, valores por defecto y
   restricciones).
     SISTEMA_ROLES            catálogo de roles (Administrador, Vendedor, ...)
     SISTEMA_USUARIO_ROL      roles de cada usuario
     SISTEMA_USUARIO_ALMACEN  almacenes a cargo de cada encargado
     CLIENTE_EXTENSION        límite de crédito y datos extra del cliente
   ============================================================================= */

IF OBJECT_ID('dbo.SISTEMA_ROLES', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_ROLES (
        id          INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        nombre      VARCHAR(50)  NOT NULL UNIQUE,
        descripcion VARCHAR(200) NULL,
        activo      BIT          NOT NULL DEFAULT (1),
        createdAt   DATETIME2(7) NOT NULL DEFAULT (GETDATE()),
        updatedAt   DATETIME2(7) NOT NULL DEFAULT (GETDATE())
    );
END
GO

IF OBJECT_ID('dbo.SISTEMA_USUARIO_ROL', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_USUARIO_ROL (
        id         INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        cod_usu    VARCHAR(7)   NOT NULL,
        id_rol     INT          NOT NULL,
        asignadoAt DATETIME2(7) NOT NULL DEFAULT (GETDATE()),
        CONSTRAINT UQ_SUROL_USU_ROL UNIQUE (cod_usu, id_rol),
        CONSTRAINT FK_SUROL_ROL FOREIGN KEY (id_rol) REFERENCES dbo.SISTEMA_ROLES (id)
    );
END
GO

IF OBJECT_ID('dbo.SISTEMA_USUARIO_ALMACEN', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_USUARIO_ALMACEN (
        id        INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        cod_usu   VARCHAR(7)   NOT NULL,
        cod_suc   VARCHAR(5)   NOT NULL,
        activo    BIT          NOT NULL DEFAULT (1),
        createdAt DATETIME2(7) NOT NULL DEFAULT (GETDATE()),
        CONSTRAINT UQ_USU_ALM UNIQUE (cod_usu, cod_suc)
    );
END
GO

IF OBJECT_ID('dbo.CLIENTE_EXTENSION', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.CLIENTE_EXTENSION (
        id                  INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        cod_cli             INT          NOT NULL UNIQUE,
        acepta_devoluciones BIT          NOT NULL DEFAULT (1),
        limite_credito      MONEY        NULL,
        nivel_fidelidad     INT          NOT NULL DEFAULT (0),
        observaciones       VARCHAR(500) NULL,
        createdAt           DATETIME2(7) NOT NULL DEFAULT (GETDATE()),
        updatedAt           DATETIME2(7) NOT NULL DEFAULT (GETDATE())
    );
END
GO

IF NOT EXISTS (SELECT 1 FROM dbo.SISTEMA_ROLES WHERE nombre = 'Administrador')
    INSERT INTO dbo.SISTEMA_ROLES (nombre, descripcion, activo, createdAt, updatedAt)
    VALUES ('Administrador',
            'Acceso completo: usuarios, roles, almacenes, auditoría y reportes',
            1, GETDATE(), GETDATE());
GO

/* =============================================================================
   1. Roles para traspasos
     - Encargado de Almacen: registra traspasos desde el/los almacén(es) que
       tiene asignados en SISTEMA_USUARIO_ALMACEN.
     - Vendedor: firma las salidas a venta (almacén de tienda -> MOTOR ZONE).
   ============================================================================= */

IF NOT EXISTS (SELECT 1 FROM dbo.SISTEMA_ROLES WHERE nombre = 'Encargado de Almacen')
    INSERT INTO dbo.SISTEMA_ROLES (nombre, descripcion, activo, createdAt, updatedAt)
    VALUES ('Encargado de Almacen',
            'Registra traspasos desde los almacenes que tiene asignados',
            1, GETDATE(), GETDATE());

IF NOT EXISTS (SELECT 1 FROM dbo.SISTEMA_ROLES WHERE nombre = 'Vendedor')
    INSERT INTO dbo.SISTEMA_ROLES (nombre, descripcion, activo, createdAt, updatedAt)
    VALUES ('Vendedor',
            'Vende y firma la salida de productos de los almacenes de la tienda',
            1, GETDATE(), GETDATE());
GO

/* =============================================================================
   2. SISTEMA_TRASPASO_AUTORIZACION
   Firma digital de traspasos entre almacenes (reemplaza el talonario físico).

   Tipos (los calcula el backend según origen y destino, no los elige el usuario):
     INGRESO_TIENDA   almacén FUERA de la tienda  -> almacén DENTRO de la tienda.
                      Firma el mismo encargado que registra (con su contraseña).
     SALIDA_VENTA     almacén DENTRO de la tienda -> principal (MOTOR ZONE 00011)
                      para vender. Firma el VENDEDOR que se lleva el producto.
     ENTRE_ALMACENES  cualquier otro traspaso. Firma el encargado que registra.
     DEVOLUCION       regreso al almacén de origen de lo que no se vendió de una
                      SALIDA_VENTA (ver bloque 4). Firma el encargado que recibe.

   Fecha y hora:
     Las calcula SQL Server desde su hora UTC menos 4 horas (Bolivia es UTC-4
     todo el año, sin horario de verano). No dependen de la PC del usuario ni
     de la zona horaria del servidor, y el backend no las recibe del cliente.
   ============================================================================= */

IF OBJECT_ID('dbo.SISTEMA_TRASPASO_AUTORIZACION', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_TRASPASO_AUTORIZACION (
        ID_TA              INT IDENTITY(1,1) NOT NULL,
        COD_REM            VARCHAR(16)  NOT NULL,   -- REMISION_S.COD_REM (salida)
        COD_REM_E          VARCHAR(16)  NULL,       -- REMISION_E.COD_REM (entrada)
        TIPO               VARCHAR(16)  NOT NULL,   -- INGRESO_TIENDA | SALIDA_VENTA | ENTRE_ALMACENES
        SUC_ORI            VARCHAR(5)   NOT NULL,   -- almacén de origen
        SUC_DES            VARCHAR(5)   NOT NULL,   -- almacén de destino
        COD_USU_ENCARGADO  VARCHAR(7)   NOT NULL,   -- quien registra y autoriza (usuario del token)
        COD_USU_FIRMANTE   VARCHAR(7)   NOT NULL,   -- quien firma: el vendedor (SALIDA_VENTA) o el propio encargado

        -- Hora local de Bolivia generada por el servidor de BD (no editable desde la app)
        FECHA_HORA         DATETIME2(0) NOT NULL
            CONSTRAINT DF_STA_FECHA_HORA DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),
        FECHA              AS CAST(FECHA_HORA AS DATE)    PERSISTED,
        HORA               AS CAST(FECHA_HORA AS TIME(0)) PERSISTED,

        -- SALIDA_VENTA: COMPLETADO -> PARCIAL | DEVUELTO (bloque 11)
        -- Otros tipos:  COMPLETADO
        ESTADO             VARCHAR(10)  NOT NULL,
        ID_TA_ORIGEN       INT          NULL,       -- en una devolución: el traspaso que se devuelve
        COD_VENTA          VARCHAR(18)  NULL,       -- venta en la que salió el producto
        OBS                VARCHAR(512) NULL,

        CONSTRAINT PK_SISTEMA_TRASPASO_AUTORIZACION PRIMARY KEY (ID_TA),
        CONSTRAINT CK_STA_TIPO   CHECK (TIPO IN ('INGRESO_TIENDA', 'SALIDA_VENTA', 'ENTRE_ALMACENES', 'DEVOLUCION')),
        CONSTRAINT CK_STA_ESTADO CHECK (ESTADO IN ('PENDIENTE', 'VENDIDO', 'DEVUELTO', 'COMPLETADO')),
        -- En una salida a venta firman dos personas distintas
        CONSTRAINT CK_STA_FIRMANTE CHECK (TIPO <> 'SALIDA_VENTA' OR COD_USU_FIRMANTE <> COD_USU_ENCARGADO),

        CONSTRAINT FK_STA_REMISION_S FOREIGN KEY (COD_REM)           REFERENCES dbo.REMISION_S (COD_REM),
        CONSTRAINT FK_STA_SUC_ORI    FOREIGN KEY (SUC_ORI)           REFERENCES dbo.SUCURSAL (COD_SUC),
        CONSTRAINT FK_STA_SUC_DES    FOREIGN KEY (SUC_DES)           REFERENCES dbo.SUCURSAL (COD_SUC),
        CONSTRAINT FK_STA_ENCARGADO  FOREIGN KEY (COD_USU_ENCARGADO) REFERENCES dbo.USUARIO (COD_USU),
        CONSTRAINT FK_STA_FIRMANTE   FOREIGN KEY (COD_USU_FIRMANTE)  REFERENCES dbo.USUARIO (COD_USU),
        CONSTRAINT FK_STA_ORIGEN     FOREIGN KEY (ID_TA_ORIGEN)      REFERENCES dbo.SISTEMA_TRASPASO_AUTORIZACION (ID_TA),
        CONSTRAINT UQ_STA_COD_REM    UNIQUE (COD_REM)
    );

    CREATE INDEX IX_STA_FIRMANTE_ESTADO ON dbo.SISTEMA_TRASPASO_AUTORIZACION (COD_USU_FIRMANTE, ESTADO);
    CREATE INDEX IX_STA_FECHA           ON dbo.SISTEMA_TRASPASO_AUTORIZACION (FECHA);
END
GO

-- Comprobación: debe mostrar la hora actual de Bolivia
-- SELECT DATEADD(HOUR, -4, SYSUTCDATETIME()) AS hora_bolivia;

/* =============================================================================
   3. Ejemplo: asignar un encargado a su almacén (cambiar los códigos reales)
   Descomentar y ejecutar por cada encargado. También se puede hacer desde
   POST /api/roles/asignar y POST /api/almacenes/asignar.
   ============================================================================= */

-- -- Rol
-- INSERT INTO dbo.SISTEMA_USUARIO_ROL (cod_usu, id_rol, asignadoAt)
-- SELECT '0000123', id, GETDATE() FROM dbo.SISTEMA_ROLES WHERE nombre = 'Encargado de Almacen';
--
-- -- Almacén que maneja
-- INSERT INTO dbo.SISTEMA_USUARIO_ALMACEN (cod_usu, cod_suc, activo, createdAt)
-- VALUES ('0000123', '00005', 1, GETDATE());
--
-- -- Vendedor (para que aparezca en el combo de firma)
-- INSERT INTO dbo.SISTEMA_USUARIO_ROL (cod_usu, id_rol, asignadoAt)
-- SELECT '0000456', id, GETDATE() FROM dbo.SISTEMA_ROLES WHERE nombre = 'Vendedor';

/* =============================================================================
   4. Tipo de traspaso DEVOLUCION
   Para instalaciones donde la tabla del bloque 2 ya existía: vuelve a crear
   CK_STA_TIPO aceptando también 'DEVOLUCION'.
   ============================================================================= */

IF EXISTS (SELECT 1 FROM sys.check_constraints
           WHERE name = 'CK_STA_TIPO'
             AND parent_object_id = OBJECT_ID('dbo.SISTEMA_TRASPASO_AUTORIZACION')
             AND definition NOT LIKE '%DEVOLUCION%')
BEGIN
    ALTER TABLE dbo.SISTEMA_TRASPASO_AUTORIZACION DROP CONSTRAINT CK_STA_TIPO;
    ALTER TABLE dbo.SISTEMA_TRASPASO_AUTORIZACION ADD CONSTRAINT CK_STA_TIPO
        CHECK (TIPO IN ('INGRESO_TIENDA', 'SALIDA_VENTA', 'ENTRE_ALMACENES', 'DEVOLUCION'));
END
GO

/* =============================================================================
   5. SISTEMA_TRASPASO_DET
   Por cada producto de una SALIDA_VENTA: cuánto se llevó el vendedor, cuánto
   ya vendió y cuánto devolvió al almacén de origen. El estado del traspaso
   sale de aquí:
     PENDIENTE  queda algo sin vender ni devolver
     VENDIDO    todo resuelto y al menos una unidad vendida
     DEVUELTO   todo resuelto y nada vendido (todo volvió al almacén)
   ============================================================================= */

IF OBJECT_ID('dbo.SISTEMA_TRASPASO_DET', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_TRASPASO_DET (
        ID_TAD         INT IDENTITY(1,1) NOT NULL,
        ID_TA          INT          NOT NULL,   -- SISTEMA_TRASPASO_AUTORIZACION
        ID_FAB         INT          NOT NULL,   -- PROV_PRO.ID_FAB
        COD_FAB        VARCHAR(50)  NOT NULL,
        CANTIDAD       INT          NOT NULL,   -- unidades que se llevó
        CANT_VENDIDA   INT          NOT NULL CONSTRAINT DF_STD_VENDIDA  DEFAULT (0),
        CANT_DEVUELTA  INT          NOT NULL CONSTRAINT DF_STD_DEVUELTA DEFAULT (0),

        CONSTRAINT PK_SISTEMA_TRASPASO_DET PRIMARY KEY (ID_TAD),
        CONSTRAINT UQ_STD_TA_FAB UNIQUE (ID_TA, ID_FAB),
        CONSTRAINT CK_STD_CANTIDADES CHECK (
            CANTIDAD > 0 AND CANT_VENDIDA >= 0 AND CANT_DEVUELTA >= 0
            AND CANT_VENDIDA + CANT_DEVUELTA <= CANTIDAD),
        CONSTRAINT FK_STD_TA  FOREIGN KEY (ID_TA)  REFERENCES dbo.SISTEMA_TRASPASO_AUTORIZACION (ID_TA),
        CONSTRAINT FK_STD_FAB FOREIGN KEY (ID_FAB) REFERENCES dbo.PROV_PRO (ID_FAB)
    );

    CREATE INDEX IX_STD_FAB ON dbo.SISTEMA_TRASPASO_DET (ID_FAB);
END
GO

-- Detalle de las salidas a venta registradas antes de existir esta tabla
INSERT INTO dbo.SISTEMA_TRASPASO_DET (ID_TA, ID_FAB, COD_FAB, CANTIDAD)
SELECT ta.ID_TA, ds.ID_FAB, MAX(ds.COD_FAB), SUM(ds.CANTIDAD)
FROM dbo.SISTEMA_TRASPASO_AUTORIZACION ta
INNER JOIN dbo.DET_REMIS ds ON ds.COD_REM = ta.COD_REM
WHERE ta.TIPO = 'SALIDA_VENTA'
  AND ds.CANTIDAD > 0
  AND NOT EXISTS (SELECT 1 FROM dbo.SISTEMA_TRASPASO_DET d WHERE d.ID_TA = ta.ID_TA)
GROUP BY ta.ID_TA, ds.ID_FAB;
GO

/* =============================================================================
   6. SISTEMA_TRASPASO_VENTA
   Rastro de en qué venta (o crédito) salió cada producto de una SALIDA_VENTA.
   ============================================================================= */

IF OBJECT_ID('dbo.SISTEMA_TRASPASO_VENTA', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_TRASPASO_VENTA (
        ID_TV       INT IDENTITY(1,1) NOT NULL,
        ID_TAD      INT          NOT NULL,   -- SISTEMA_TRASPASO_DET
        TIPO_DOC    VARCHAR(7)   NOT NULL,   -- VENTA | CREDITO
        COD_DOC     VARCHAR(18)  NOT NULL,   -- VENTA.COD_VENTA o CREDITO.COD_CRE
        CANTIDAD    INT          NOT NULL,
        FECHA_HORA  DATETIME2(0) NOT NULL
            CONSTRAINT DF_STV_FECHA_HORA DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),

        CONSTRAINT PK_SISTEMA_TRASPASO_VENTA PRIMARY KEY (ID_TV),
        CONSTRAINT CK_STV_TIPO_DOC CHECK (TIPO_DOC IN ('VENTA', 'CREDITO')),
        CONSTRAINT CK_STV_CANTIDAD CHECK (CANTIDAD > 0),
        CONSTRAINT FK_STV_TAD FOREIGN KEY (ID_TAD) REFERENCES dbo.SISTEMA_TRASPASO_DET (ID_TAD)
    );

    CREATE INDEX IX_STV_TAD ON dbo.SISTEMA_TRASPASO_VENTA (ID_TAD);
    CREATE INDEX IX_STV_DOC ON dbo.SISTEMA_TRASPASO_VENTA (TIPO_DOC, COD_DOC);
END
GO

/* =============================================================================
   7. SISTEMA_PRODUCTO_AUDITORIA
   Rastro de auditoría de productos: quién creó o editó un producto, cuándo
   (hora de Bolivia generada por SQL Server) y los datos antes y después.
   DATOS_ANTERIORES y DATOS_NUEVOS guardan el producto en formato JSON.
   ============================================================================= */

IF OBJECT_ID('dbo.SISTEMA_PRODUCTO_AUDITORIA', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_PRODUCTO_AUDITORIA (
        ID_PA             INT IDENTITY(1,1) NOT NULL,
        ACCION            VARCHAR(6)    NOT NULL,   -- CREAR | EDITAR
        ID_PRO            INT           NOT NULL,   -- PRODUCTO.ID_PRO
        ID_FAB            INT           NOT NULL,   -- PROV_PRO.ID_FAB
        COD_FAB           VARCHAR(50)   NOT NULL,   -- copia para buscar sin JOIN
        DESC_PRO          VARCHAR(150)  NOT NULL,   -- descripción al momento del cambio
        COD_USU           VARCHAR(7)    NOT NULL,   -- quien hizo el cambio
        COD_EMP           VARCHAR(3)    NOT NULL,

        FECHA_HORA        DATETIME2(0)  NOT NULL
            CONSTRAINT DF_SPA_FECHA_HORA DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),
        FECHA             AS CAST(FECHA_HORA AS DATE)    PERSISTED,
        HORA              AS CAST(FECHA_HORA AS TIME(0)) PERSISTED,

        CAMPOS            VARCHAR(500)  NULL,       -- campos modificados, separados por coma
        DATOS_ANTERIORES  NVARCHAR(MAX) NULL,       -- JSON; NULL al crear
        DATOS_NUEVOS      NVARCHAR(MAX) NOT NULL,   -- JSON

        CONSTRAINT PK_SISTEMA_PRODUCTO_AUDITORIA PRIMARY KEY (ID_PA),
        CONSTRAINT CK_SPA_ACCION CHECK (ACCION IN ('CREAR', 'EDITAR')),
        CONSTRAINT FK_SPA_PRODUCTO FOREIGN KEY (ID_PRO)  REFERENCES dbo.PRODUCTO (ID_PRO),
        CONSTRAINT FK_SPA_PROV_PRO FOREIGN KEY (ID_FAB)  REFERENCES dbo.PROV_PRO (ID_FAB),
        CONSTRAINT FK_SPA_USUARIO  FOREIGN KEY (COD_USU) REFERENCES dbo.USUARIO (COD_USU)
    );

    CREATE INDEX IX_SPA_FECHA  ON dbo.SISTEMA_PRODUCTO_AUDITORIA (FECHA);
    CREATE INDEX IX_SPA_ID_FAB ON dbo.SISTEMA_PRODUCTO_AUDITORIA (ID_FAB);
END
GO

/* =============================================================================
   8. CANT_ANULADA en SISTEMA_TRASPASO_VENTA
   Al anular una venta, lo que había salido de una salida a venta vuelve a su
   almacén de origen. Aquí queda cuántas unidades de ese registro se anularon
   (el registro no se borra: se conserva el rastro de la venta original).
   ============================================================================= */

IF COL_LENGTH('dbo.SISTEMA_TRASPASO_VENTA', 'CANT_ANULADA') IS NULL
BEGIN
    ALTER TABLE dbo.SISTEMA_TRASPASO_VENTA
        ADD CANT_ANULADA INT NOT NULL CONSTRAINT DF_STV_ANULADA DEFAULT (0);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_STV_ANULADA')
BEGIN
    ALTER TABLE dbo.SISTEMA_TRASPASO_VENTA
        ADD CONSTRAINT CK_STV_ANULADA CHECK (CANT_ANULADA >= 0 AND CANT_ANULADA <= CANTIDAD);
END
GO

/* =============================================================================
   9. SISTEMA_DEVOLUCION_REGISTRO
   Una fila por producto en cada devolución (de contado o de crédito).
   Las filas de una misma operación comparten ID_GRUPO. Guarda lo que la BD
   legacy no guarda:
     - quién la registró y qué vendedor la firmó con su contraseña
     - fecha y hora de Bolivia de cada devolución (DET_DEVOLUCION acumula)
     - a qué almacén reingresó cada producto (para el kardex)
     - en un cambio de producto (parte 5): los productos que el cliente se
       lleva (MOVIMIENTO = 'LLEVA') y la venta que se generó (COD_VENTA_CAMBIO)
   ============================================================================= */

IF OBJECT_ID('dbo.SISTEMA_DEVOLUCION_REGISTRO', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_DEVOLUCION_REGISTRO (
        ID_DR             INT IDENTITY(1,1) NOT NULL,
        ID_GRUPO          UNIQUEIDENTIFIER NOT NULL,   -- una operación = un grupo
        TIPO_DOC          VARCHAR(8)    NOT NULL,      -- VENTA | CREDITO (documento original)
        COD_DOC           VARCHAR(18)   NOT NULL,      -- VENTA.COD_VENTA o CREDITO.COD_CRE
        COD_DEVC          INT           NULL,          -- DEVOLUCION_CREDITO.COD_DEVC (solo crédito)
        MOVIMIENTO        VARCHAR(8)    NOT NULL       -- DEVUELVE (entra al almacén) | LLEVA (sale, cambio)
            CONSTRAINT DF_SDR_MOVIMIENTO DEFAULT ('DEVUELVE'),

        ID_FAB            INT           NOT NULL,
        COD_FAB           VARCHAR(50)   NOT NULL,
        CANTIDAD          INT           NOT NULL,
        PRECIO            DECIMAL(18,4) NOT NULL,      -- precio unitario en Bs
        TOTAL             DECIMAL(18,4) NOT NULL,
        COD_SUC           VARCHAR(5)    NOT NULL,      -- almacén al que reingresa / del que sale

        COD_EMP           VARCHAR(3)    NOT NULL,
        COD_USU_REGISTRA  VARCHAR(7)    NOT NULL,      -- usuario del token
        COD_USU_FIRMANTE  VARCHAR(7)    NOT NULL,      -- vendedor que firmó con su contraseña

        -- Hora local de Bolivia generada por el servidor de BD (no editable desde la app)
        FECHA_HORA        DATETIME2(0)  NOT NULL
            CONSTRAINT DF_SDR_FECHA_HORA DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),
        FECHA             AS CAST(FECHA_HORA AS DATE)    PERSISTED,
        HORA              AS CAST(FECHA_HORA AS TIME(0)) PERSISTED,

        COD_VENTA_CAMBIO  VARCHAR(18)   NULL,          -- venta generada en un cambio de producto
        OBS               VARCHAR(512)  NULL,

        CONSTRAINT PK_SISTEMA_DEVOLUCION_REGISTRO PRIMARY KEY (ID_DR),
        CONSTRAINT CK_SDR_TIPO_DOC   CHECK (TIPO_DOC IN ('VENTA', 'CREDITO')),
        CONSTRAINT CK_SDR_MOVIMIENTO CHECK (MOVIMIENTO IN ('DEVUELVE', 'LLEVA')),
        CONSTRAINT CK_SDR_CANTIDAD   CHECK (CANTIDAD > 0),
        CONSTRAINT FK_SDR_PROV_PRO   FOREIGN KEY (ID_FAB)           REFERENCES dbo.PROV_PRO (ID_FAB),
        CONSTRAINT FK_SDR_SUCURSAL   FOREIGN KEY (COD_SUC)          REFERENCES dbo.SUCURSAL (COD_SUC),
        CONSTRAINT FK_SDR_REGISTRA   FOREIGN KEY (COD_USU_REGISTRA) REFERENCES dbo.USUARIO (COD_USU),
        CONSTRAINT FK_SDR_FIRMANTE   FOREIGN KEY (COD_USU_FIRMANTE) REFERENCES dbo.USUARIO (COD_USU)
    );

    CREATE INDEX IX_SDR_DOC    ON dbo.SISTEMA_DEVOLUCION_REGISTRO (TIPO_DOC, COD_DOC);
    CREATE INDEX IX_SDR_GRUPO  ON dbo.SISTEMA_DEVOLUCION_REGISTRO (ID_GRUPO);
    CREATE INDEX IX_SDR_ID_FAB ON dbo.SISTEMA_DEVOLUCION_REGISTRO (ID_FAB);
END
GO

/* =============================================================================
   10. SISTEMA_AUDITORIA
   Rastro de auditoría general: una fila por operación, con quién la hizo, la
   hora de Bolivia (la pone el servidor de BD), el módulo y la acción, el
   documento afectado y el detalle antes → después en JSON.
   Módulos: VENTA, CREDITO, PAGO, DEVOLUCION, TIPO_CAMBIO, ROL, ALMACEN,
            CLIENTE, USUARIO.
   La auditoría de productos sigue en SISTEMA_PRODUCTO_AUDITORIA (bloque 7) y
   la de traspasos en SISTEMA_TRASPASO_AUTORIZACION (bloque 2).
   La API solo inserta y consulta: no hay endpoint para editar ni borrar.
   ============================================================================= */

IF OBJECT_ID('dbo.SISTEMA_AUDITORIA', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_AUDITORIA (
        ID_AUD            BIGINT IDENTITY(1,1) NOT NULL,
        COD_EMP           VARCHAR(3)    NOT NULL,
        COD_USU           VARCHAR(7)    NOT NULL,      -- usuario del token

        -- Hora local de Bolivia generada por el servidor de BD (no editable desde la app)
        FECHA_HORA        DATETIME2(0)  NOT NULL
            CONSTRAINT DF_SAU_FECHA_HORA DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),
        FECHA             AS CAST(FECHA_HORA AS DATE)    PERSISTED,
        HORA              AS CAST(FECHA_HORA AS TIME(0)) PERSISTED,

        MODULO            VARCHAR(20)   NOT NULL,
        ACCION            VARCHAR(20)   NOT NULL,      -- CREAR, CONFIRMAR, ANULAR, PAGAR, ASIGNAR, QUITAR, EDITAR…
        DOCUMENTO         VARCHAR(40)   NULL,          -- COD_VENTA, COD_CRE, rol, alias…
        DESCRIPCION       VARCHAR(400)  NOT NULL,
        DATOS_ANTERIORES  NVARCHAR(MAX) NULL,          -- JSON
        DATOS_NUEVOS      NVARCHAR(MAX) NULL,          -- JSON

        CONSTRAINT PK_SISTEMA_AUDITORIA PRIMARY KEY (ID_AUD),
        CONSTRAINT CK_SAU_MODULO CHECK (MODULO IN (
            'VENTA', 'CREDITO', 'PAGO', 'DEVOLUCION', 'TIPO_CAMBIO',
            'ROL', 'ALMACEN', 'CLIENTE', 'USUARIO')),
        CONSTRAINT FK_SAU_USUARIO FOREIGN KEY (COD_USU) REFERENCES dbo.USUARIO (COD_USU)
    );

    CREATE INDEX IX_SAU_EMP_FECHA ON dbo.SISTEMA_AUDITORIA (COD_EMP, FECHA);
    CREATE INDEX IX_SAU_MODULO    ON dbo.SISTEMA_AUDITORIA (MODULO, ACCION);
    CREATE INDEX IX_SAU_DOCUMENTO ON dbo.SISTEMA_AUDITORIA (DOCUMENTO);
END
GO

/* =============================================================================
   11. Estados de las salidas (traspasos SALIDA_VENTA, hacia MOTOR ZONE)
   El almacén no sabe si un producto se vendió: la salida no se enlaza con
   ventas. Firman encargado y vendedor y la salida queda COMPLETADO; si luego
   el vendedor devuelve, queda PARCIAL (devolvió una parte) o DEVUELTO (todo).
     - Pasa las salidas existentes (PENDIENTE / VENDIDO) al estado nuevo según
       lo que ya se devolvió.
     - Reemplaza CK_STA_ESTADO para aceptar solo COMPLETADO, PARCIAL y DEVUELTO.
   Las columnas CANT_VENDIDA y SISTEMA_TRASPASO_VENTA quedan sin uso (no se
   borran: conservan la historia).
   ============================================================================= */

IF EXISTS (SELECT 1 FROM sys.check_constraints
           WHERE name = 'CK_STA_ESTADO' AND definition NOT LIKE '%PARCIAL%')
BEGIN
    ALTER TABLE dbo.SISTEMA_TRASPASO_AUTORIZACION DROP CONSTRAINT CK_STA_ESTADO;
END
GO

IF OBJECT_ID('dbo.SISTEMA_TRASPASO_DET', 'U') IS NOT NULL
BEGIN
    UPDATE ta
    SET ESTADO = CASE
            WHEN ISNULL(d.devuelta, 0) <= 0          THEN 'COMPLETADO'
            WHEN ISNULL(d.devuelta, 0) >= d.total    THEN 'DEVUELTO'
            ELSE 'PARCIAL'
        END
    FROM dbo.SISTEMA_TRASPASO_AUTORIZACION ta
    LEFT JOIN (
        SELECT ID_TA, SUM(CANTIDAD) as total, SUM(CANT_DEVUELTA) as devuelta
        FROM dbo.SISTEMA_TRASPASO_DET
        GROUP BY ID_TA
    ) d ON d.ID_TA = ta.ID_TA
    WHERE ta.TIPO = 'SALIDA_VENTA'
      AND ta.ESTADO IN ('PENDIENTE', 'VENDIDO', 'DEVUELTO');
END
GO

-- Cualquier otro estado viejo que quede (no debería) pasa a COMPLETADO
UPDATE dbo.SISTEMA_TRASPASO_AUTORIZACION
SET ESTADO = 'COMPLETADO'
WHERE ESTADO NOT IN ('COMPLETADO', 'PARCIAL', 'DEVUELTO');
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_STA_ESTADO')
BEGIN
    ALTER TABLE dbo.SISTEMA_TRASPASO_AUTORIZACION ADD CONSTRAINT CK_STA_ESTADO
        CHECK (ESTADO IN ('COMPLETADO', 'PARCIAL', 'DEVUELTO'));
END
GO

/* =============================================================================
   12. Pago por QR y revisión de ventas
   Roles nuevos (un mismo usuario puede tener Vendedor, Revisor y Cuenta QR):
     - Revisor:   revisa físicamente los productos de una venta y la firma con
                  su contraseña. No puede revisar una venta que él mismo hizo.
                  La revisión no tiene tabla: queda en la descripción de la
                  venta en SISTEMA_AUDITORIA ("-revisado por: …").
     - Cuenta QR: dueño de la cuenta que genera el QR en su celular. Cuando le
                  llega el pago, lo confirma con su contraseña.

   SISTEMA_PAGO_QR: un registro por cobro hecho por QR.
     TIPO = VENTA          DOCUMENTO = COD_VENTA
            PAGO_CREDITO   DOCUMENTO = COD_CRE   (N_PAGO del pago en N_PAGO)
            PAGO_MULTIPLE  DOCUMENTO = cod_cli   (créditos saldados en DETALLE)
     Los productos de una venta se leen de DET_VENTA (no se copian aquí).
     Fecha y hora de Bolivia las pone el servidor de BD.
   ============================================================================= */

IF NOT EXISTS (SELECT 1 FROM dbo.SISTEMA_ROLES WHERE nombre = 'Revisor')
    INSERT INTO dbo.SISTEMA_ROLES (nombre, descripcion, activo, createdAt, updatedAt)
    VALUES ('Revisor',
            'Revisa físicamente los productos de una venta y la firma',
            1, GETDATE(), GETDATE());

IF NOT EXISTS (SELECT 1 FROM dbo.SISTEMA_ROLES WHERE nombre = 'Cuenta QR')
    INSERT INTO dbo.SISTEMA_ROLES (nombre, descripcion, activo, createdAt, updatedAt)
    VALUES ('Cuenta QR',
            'Recibe pagos por QR en su cuenta y los confirma con su contraseña',
            1, GETDATE(), GETDATE());
GO

IF OBJECT_ID('dbo.SISTEMA_PAGO_QR', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_PAGO_QR (
        ID_PAGO_QR        INT IDENTITY(1,1) NOT NULL,
        COD_EMP           VARCHAR(3)    NOT NULL,
        TIPO              VARCHAR(20)   NOT NULL,
        DOCUMENTO         VARCHAR(18)   NOT NULL,      -- COD_VENTA, COD_CRE o cod_cli
        N_PAGO            VARCHAR(20)   NULL,          -- solo PAGO_CREDITO
        MONTO             DECIMAL(12,2) NOT NULL,
        COD_USU_CUENTA    VARCHAR(7)    NOT NULL,      -- dueño de la cuenta QR (firmó)
        COD_USU_REGISTRA  VARCHAR(7)    NOT NULL,      -- vendedor / usuario que cobró
        DETALLE           VARCHAR(400)  NULL,

        FECHA_HORA        DATETIME2(0)  NOT NULL
            CONSTRAINT DF_SPQ_FECHA_HORA DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),
        FECHA             AS CAST(FECHA_HORA AS DATE) PERSISTED,

        CONSTRAINT PK_SISTEMA_PAGO_QR PRIMARY KEY (ID_PAGO_QR),
        CONSTRAINT CK_SPQ_TIPO CHECK (TIPO IN ('VENTA', 'PAGO_CREDITO', 'PAGO_MULTIPLE')),
        CONSTRAINT CK_SPQ_MONTO CHECK (MONTO > 0),
        CONSTRAINT FK_SPQ_CUENTA   FOREIGN KEY (COD_USU_CUENTA)   REFERENCES dbo.USUARIO (COD_USU),
        CONSTRAINT FK_SPQ_REGISTRA FOREIGN KEY (COD_USU_REGISTRA) REFERENCES dbo.USUARIO (COD_USU)
    );

    CREATE INDEX IX_SPQ_EMP_FECHA ON dbo.SISTEMA_PAGO_QR (COD_EMP, FECHA);
    CREATE INDEX IX_SPQ_DOCUMENTO ON dbo.SISTEMA_PAGO_QR (TIPO, DOCUMENTO);
END
GO

/* =============================================================================
   13. Acceso al Kardex
   Cada almacén tiene su propio kardex de cada producto. En el sistema legacy
   el almacén salía del usuario (USUARIO.COD_SUC admite uno solo), por eso
   hacía falta un usuario por almacén. Aquí un mismo usuario puede ver el
   kardex de varios almacenes: SISTEMA_USUARIO_KARDEX guarda cuáles.

   - Rol "Acceso al Kardex": puede abrir la pantalla Kardex, solo de los
     almacenes que tiene asignados en SISTEMA_USUARIO_KARDEX.
   - El Administrador ve el kardex de todos los almacenes sin asignación.
   - Es independiente de SISTEMA_USUARIO_ALMACEN (almacenes para traspasos):
     un encargado de almacén necesita además este rol para ver el kardex.
   No toca tablas legacy.
   ============================================================================= */

IF NOT EXISTS (SELECT 1 FROM dbo.SISTEMA_ROLES WHERE nombre = 'Acceso al Kardex')
    INSERT INTO dbo.SISTEMA_ROLES (nombre, descripcion, activo, createdAt, updatedAt)
    VALUES ('Acceso al Kardex',
            'Ve el kardex de los almacenes que tiene asignados',
            1, GETDATE(), GETDATE());
GO

IF OBJECT_ID('dbo.SISTEMA_USUARIO_KARDEX', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_USUARIO_KARDEX (
        id         INT IDENTITY(1,1) NOT NULL,
        cod_usu    VARCHAR(7)   NOT NULL,
        cod_suc    VARCHAR(5)   NOT NULL,
        activo     BIT          NOT NULL CONSTRAINT DF_SUK_ACTIVO DEFAULT (1),
        createdAt  DATETIME2(0) NOT NULL
            CONSTRAINT DF_SUK_CREATED DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),

        CONSTRAINT PK_SISTEMA_USUARIO_KARDEX PRIMARY KEY (id),
        CONSTRAINT UQ_SUK_USUARIO_SUC UNIQUE (cod_usu, cod_suc),
        CONSTRAINT FK_SUK_USUARIO  FOREIGN KEY (cod_usu) REFERENCES dbo.USUARIO (COD_USU),
        CONSTRAINT FK_SUK_SUCURSAL FOREIGN KEY (cod_suc) REFERENCES dbo.SUCURSAL (COD_SUC)
    );
END
GO

-- Ejemplo (también se hace desde Asignar rol):
-- INSERT INTO dbo.SISTEMA_USUARIO_ROL (cod_usu, id_rol, asignadoAt)
-- SELECT '0000123', id, GETDATE() FROM dbo.SISTEMA_ROLES WHERE nombre = 'Acceso al Kardex';
-- INSERT INTO dbo.SISTEMA_USUARIO_KARDEX (cod_usu, cod_suc) VALUES ('0000123', '00005');

/* =============================================================================
   14. Configuración de almacenes (la gestiona el Administrador en SIAM)
   Reemplaza las listas de almacenes que estaban fijas en el código.
   Una fila por almacén (SUCURSAL) con tres marcas independientes:
     - KARDEX:           se puede ver su kardex.
     - TRASPASO_INTERNO: puede ser origen o destino de traspasos entre almacenes
                         del mismo lugar (firman el que entrega y el que lleva).
     - TRASPASO_EXTERNO: puede ser origen o destino de traspasos desde/hacia otra
                         ubicación (firma solo el encargado del almacén de destino).
   Para un traspaso, los DOS almacenes deben tener marcada la modalidad.
   Siembra inicial (no cambia lo que ya funciona):
     - KARDEX = 1 en todos los almacenes de la empresa 001.
     - TRASPASO_INTERNO = 1 en los 8 almacenes que estaban fijos en el código.
     - TRASPASO_EXTERNO = 0 (lo activa el Administrador).
   No toca tablas legacy.
   ============================================================================= */

IF OBJECT_ID('dbo.SISTEMA_ALMACEN_CONFIG', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_ALMACEN_CONFIG (
        COD_SUC           VARCHAR(5)   NOT NULL,
        KARDEX            BIT          NOT NULL CONSTRAINT DF_SAC_KARDEX  DEFAULT (0),
        TRASPASO_INTERNO  BIT          NOT NULL CONSTRAINT DF_SAC_INTERNO DEFAULT (0),
        TRASPASO_EXTERNO  BIT          NOT NULL CONSTRAINT DF_SAC_EXTERNO DEFAULT (0),
        COD_USU_MOD       VARCHAR(7)   NULL,
        UPDATED_AT        DATETIME2(0) NOT NULL
            CONSTRAINT DF_SAC_UPDATED DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),

        CONSTRAINT PK_SISTEMA_ALMACEN_CONFIG PRIMARY KEY (COD_SUC),
        CONSTRAINT FK_SAC_SUCURSAL FOREIGN KEY (COD_SUC)     REFERENCES dbo.SUCURSAL (COD_SUC),
        CONSTRAINT FK_SAC_USUARIO  FOREIGN KEY (COD_USU_MOD) REFERENCES dbo.USUARIO (COD_USU)
    );

    INSERT INTO dbo.SISTEMA_ALMACEN_CONFIG (COD_SUC, KARDEX, TRASPASO_INTERNO, TRASPASO_EXTERNO)
    SELECT s.COD_SUC,
           1,
           CASE WHEN s.COD_SUC IN ('00011', '00005', '00006', '00007', '00010', '00012', '00013', '00014')
                THEN 1 ELSE 0 END,
           0
    FROM dbo.SUCURSAL s
    WHERE s.COD_EMP = '001';
END
GO

-- Tipo EXTERNO en las autorizaciones de traspaso
IF EXISTS (SELECT 1 FROM sys.check_constraints
           WHERE name = 'CK_STA_TIPO'
             AND parent_object_id = OBJECT_ID('dbo.SISTEMA_TRASPASO_AUTORIZACION')
             AND definition NOT LIKE '%EXTERNO%')
BEGIN
    ALTER TABLE dbo.SISTEMA_TRASPASO_AUTORIZACION DROP CONSTRAINT CK_STA_TIPO;
    ALTER TABLE dbo.SISTEMA_TRASPASO_AUTORIZACION ADD CONSTRAINT CK_STA_TIPO
        CHECK (TIPO IN ('INGRESO_TIENDA', 'SALIDA_VENTA', 'ENTRE_ALMACENES', 'DEVOLUCION', 'EXTERNO'));
END
GO

/* =============================================================================
   15. (Sin uso) Búsqueda de texto
   Este bloque creaba el catálogo y los índices Full-Text de PRODUCTO, MARCA y
   MODELO. La búsqueda de productos ahora usa LIKE, así que ya no hacen falta
   ni se necesita instalar el componente Full-Text en SQL Server.

   En las bases donde ya se crearon, los índices pueden quedarse: no afectan al
   sistema. Para quitarlos (opcional):
     DROP FULLTEXT INDEX ON dbo.PRODUCTO;
     DROP FULLTEXT INDEX ON dbo.MARCA;
     DROP FULLTEXT INDEX ON dbo.MODELO;
     DROP FULLTEXT CATALOG ftCatalogSiam;
   ============================================================================= */

/* =============================================================================
   16. Rol "Registro de Productos"
   Da acceso a la pantalla Inventario → Registro de productos, para registrar
   productos nuevos sin ser Administrador ni Encargado de Almacen. Es un rol del
   sistema: no se puede renombrar ni eliminar desde la pantalla Roles.
   ============================================================================= */

IF NOT EXISTS (SELECT 1 FROM dbo.SISTEMA_ROLES WHERE nombre = 'Registro de Productos')
    INSERT INTO dbo.SISTEMA_ROLES (nombre, descripcion, activo, createdAt, updatedAt)
    VALUES ('Registro de Productos',
            'Registra productos nuevos (código de fábrica, marca, modelo, tipo y precios)',
            1, GETDATE(), GETDATE());
GO

/* =============================================================================
   17. Rol "Créditos"
   El área de créditos (Clientes con créditos, Créditos abiertos, Créditos
   realizados y las devoluciones de créditos) deja de ser del rol Vendedor y
   pasa a este rol. Es un rol del sistema: no se puede renombrar ni eliminar.
   No se asigna solo: el Administrador lo da en Asignar Rol a quien maneje
   créditos (hasta entonces, solo el Administrador ve el área de créditos).
   ============================================================================= */

IF NOT EXISTS (SELECT 1 FROM dbo.SISTEMA_ROLES WHERE nombre = N'Créditos')
    INSERT INTO dbo.SISTEMA_ROLES (nombre, descripcion, activo, createdAt, updatedAt)
    VALUES (N'Créditos',
            N'Crea créditos, registra pagos, ve los créditos realizados y hace devoluciones de créditos',
            1, GETDATE(), GETDATE());
GO

/* =============================================================================
   18. Reportes de existencias
   Rol "Reportes" (área de reportes) y los reportes guardados: los filtros, los
   almacenes elegidos y el MOD AUTO que el encargado asigna a cada producto en el
   segundo reporte. Las cantidades y el CIFF no se guardan: se leen al abrir el
   reporte, así siempre muestran el stock del momento.
   ============================================================================= */

IF NOT EXISTS (SELECT 1 FROM dbo.SISTEMA_ROLES WHERE nombre = N'Reportes')
    INSERT INTO dbo.SISTEMA_ROLES (nombre, descripcion, activo, createdAt, updatedAt)
    VALUES (N'Reportes',
            N'Genera reportes de existencias por almacén, agrupa por MOD AUTO y los exporta a Excel y PDF',
            1, GETDATE(), GETDATE());
GO

IF OBJECT_ID('dbo.SISTEMA_REPORTE', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_REPORTE (
        ID_REPORTE        INT IDENTITY(1,1) NOT NULL,
        COD_EMP           VARCHAR(3)     NOT NULL,
        NOMBRE            NVARCHAR(100)  NOT NULL,
        FILTRO_COD_FAB    NVARCHAR(100)  NULL,
        FILTRO_DESC       NVARCHAR(150)  NULL,
        ALMACENES         VARCHAR(400)   NOT NULL,      -- COD_SUC separados por coma
        COD_USU           VARCHAR(7)     NOT NULL,      -- quien lo creó
        COD_USU_MOD       VARCHAR(7)     NOT NULL,      -- quien lo guardó por última vez
        CREADO            DATETIME2(0)   NOT NULL
            CONSTRAINT DF_SRE_CREADO DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),
        MODIFICADO        DATETIME2(0)   NOT NULL
            CONSTRAINT DF_SRE_MODIFICADO DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),

        CONSTRAINT PK_SISTEMA_REPORTE PRIMARY KEY (ID_REPORTE),
        CONSTRAINT FK_SRE_USU     FOREIGN KEY (COD_USU)     REFERENCES dbo.USUARIO (COD_USU),
        CONSTRAINT FK_SRE_USU_MOD FOREIGN KEY (COD_USU_MOD) REFERENCES dbo.USUARIO (COD_USU)
    );

    CREATE INDEX IX_SRE_EMP ON dbo.SISTEMA_REPORTE (COD_EMP, MODIFICADO);
END
GO

IF OBJECT_ID('dbo.SISTEMA_REPORTE_MOD_AUTO', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_REPORTE_MOD_AUTO (
        ID_REPORTE  INT            NOT NULL,
        ID_FAB      INT            NOT NULL,
        MOD_AUTO    NVARCHAR(200)  NOT NULL,

        CONSTRAINT PK_SISTEMA_REPORTE_MOD_AUTO PRIMARY KEY (ID_REPORTE, ID_FAB),
        CONSTRAINT FK_SRMA_REPORTE FOREIGN KEY (ID_REPORTE)
            REFERENCES dbo.SISTEMA_REPORTE (ID_REPORTE) ON DELETE CASCADE
    );
END
GO

/* =============================================================================
   19. Revisiones pendientes de las preventas
   Cada preventa queda aquí hasta que un Revisor la firma, desde la PC del
   vendedor o desde la pantalla "Revisiones pendientes". Mientras tanto:
     - la caja puede confirmarla igual (sigue en Confirmar venta marcada
       "Confirmada · falta revisión" hasta la firma);
     - el vendedor no puede registrar otra preventa;
     - el registro de la preventa en Auditoría espera en DATOS_AUDITORIA y se
       sube recién al firmarse (o al anularse la venta).
   ESTADO: P = pendiente, R = revisada, X = la venta se anuló sin revisión.
   Las ventas anteriores a este bloque no entran: la tabla empieza vacía.
   ============================================================================= */

IF OBJECT_ID('dbo.SISTEMA_VENTA_REVISION', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_VENTA_REVISION (
        COD_VENTA         VARCHAR(18)    NOT NULL,
        COD_EMP           VARCHAR(3)     NOT NULL,
        COD_USU_VENDEDOR  VARCHAR(7)     NOT NULL,
        ESTADO            CHAR(1)        NOT NULL
            CONSTRAINT DF_SVR_ESTADO DEFAULT ('P'),
        CREADO            DATETIME2(0)   NOT NULL
            CONSTRAINT DF_SVR_CREADO DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),
        COD_USU_REVISOR   VARCHAR(7)     NULL,
        REVISADO          DATETIME2(0)   NULL,
        ORIGEN            VARCHAR(12)    NULL,           -- PREVENTA (PC del vendedor) | REVISIONES (pantalla)
        DATOS_AUDITORIA   NVARCHAR(MAX)  NULL,           -- registro de la preventa, se sube al firmar

        CONSTRAINT PK_SISTEMA_VENTA_REVISION PRIMARY KEY (COD_VENTA),
        CONSTRAINT CK_SVR_ESTADO CHECK (ESTADO IN ('P', 'R', 'X')),
        CONSTRAINT FK_SVR_VENDEDOR FOREIGN KEY (COD_USU_VENDEDOR) REFERENCES dbo.USUARIO (COD_USU),
        CONSTRAINT FK_SVR_REVISOR  FOREIGN KEY (COD_USU_REVISOR)  REFERENCES dbo.USUARIO (COD_USU)
    );

    CREATE INDEX IX_SVR_PENDIENTES ON dbo.SISTEMA_VENTA_REVISION (COD_EMP, ESTADO, CREADO);
    CREATE INDEX IX_SVR_VENDEDOR   ON dbo.SISTEMA_VENTA_REVISION (COD_USU_VENDEDOR, ESTADO);
END
GO

/* =============================================================================
   20. Reporte de clasificación (reporte 3)
   Los reportes guardados también recuerdan el período (inicio y fin) con el que
   se calcularon las ventas de MOTOR ZONE. Las ventas no se guardan: se vuelven
   a calcular al abrir el reporte.
   ============================================================================= */

IF COL_LENGTH('dbo.SISTEMA_REPORTE', 'CLASIF_DESDE') IS NULL
    ALTER TABLE dbo.SISTEMA_REPORTE ADD CLASIF_DESDE DATE NULL;
GO
IF COL_LENGTH('dbo.SISTEMA_REPORTE', 'CLASIF_HASTA') IS NULL
    ALTER TABLE dbo.SISTEMA_REPORTE ADD CLASIF_HASTA DATE NULL;
GO

/* =============================================================================
   21. SISTEMA_VENTA_ALMACEN
   La tabla VENTA (legacy) no guarda el almacén y contiene las ventas de toda la
   empresa. SIAM anota aquí el almacén del que descontó el stock de cada venta que
   hace (hoy siempre MOTOR ZONE). Las ventas del sistema legacy se ubican por la
   sucursal del vendedor (USUARIO.COD_SUC): el legacy crea un usuario por sucursal.
   Al crearla se cargan las ventas que SIAM ya hizo: las que tienen registro en la
   auditoría de SIAM y las preventas (P), que solo existen en SIAM.
   ============================================================================= */

IF OBJECT_ID('dbo.SISTEMA_VENTA_ALMACEN', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.SISTEMA_VENTA_ALMACEN (
        COD_VENTA   VARCHAR(18)   NOT NULL,
        COD_SUC     VARCHAR(5)    NOT NULL,
        CREADO      DATETIME2(0)  NOT NULL
            CONSTRAINT DF_SVA_CREADO DEFAULT (DATEADD(HOUR, -4, SYSUTCDATETIME())),

        CONSTRAINT PK_SISTEMA_VENTA_ALMACEN PRIMARY KEY (COD_VENTA),
        CONSTRAINT FK_SVA_SUCURSAL FOREIGN KEY (COD_SUC) REFERENCES dbo.SUCURSAL (COD_SUC)
    );

    CREATE INDEX IX_SVA_SUC ON dbo.SISTEMA_VENTA_ALMACEN (COD_SUC);

    -- Ventas ya hechas en SIAM: todas descontaron de MOTOR ZONE (00011)
    INSERT INTO dbo.SISTEMA_VENTA_ALMACEN (COD_VENTA, COD_SUC)
    SELECT v.COD_VENTA, '00011'
    FROM dbo.VENTA v
    WHERE v.ESTADO = 'P'
       OR (OBJECT_ID('dbo.SISTEMA_AUDITORIA', 'U') IS NOT NULL
           AND EXISTS (SELECT 1 FROM dbo.SISTEMA_AUDITORIA a
                       WHERE a.MODULO = 'VENTA' AND a.DOCUMENTO = v.COD_VENTA))
       OR (OBJECT_ID('dbo.SISTEMA_VENTA_REVISION', 'U') IS NOT NULL
           AND EXISTS (SELECT 1 FROM dbo.SISTEMA_VENTA_REVISION r WHERE r.COD_VENTA = v.COD_VENTA));
END
GO

/* =============================================================================
   22. Reportes de existencias
   - SOLO_CON_EXISTENCIA: el reporte lista solo productos con TOTAL > 0 en los
     almacenes elegidos.
   - CLASIF_COD_SUC: sucursal cuyas ventas calcula la clasificación (reporte 3).
     NULL = MOTOR ZONE.
   ============================================================================= */

IF COL_LENGTH('dbo.SISTEMA_REPORTE', 'SOLO_CON_EXISTENCIA') IS NULL
    ALTER TABLE dbo.SISTEMA_REPORTE ADD SOLO_CON_EXISTENCIA BIT NOT NULL
        CONSTRAINT DF_SRE_SOLO_EXIST DEFAULT (0);
GO
IF COL_LENGTH('dbo.SISTEMA_REPORTE', 'CLASIF_COD_SUC') IS NULL
    ALTER TABLE dbo.SISTEMA_REPORTE ADD CLASIF_COD_SUC VARCHAR(5) NULL;
GO
