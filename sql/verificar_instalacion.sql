/* =============================================================================
   SIAM — Verificación de la instalación
   -----------------------------------------------------------------------------
   Ejecutar sobre la base donde se instaló SIAM, después de sql/siam_scripts.sql
   y sql/admin_inicial.sql. Solo lee: no modifica nada.

   Devuelve una tabla con un renglón por chequeo:
     OK     todo bien
     FALTA  SIAM no va a funcionar bien hasta corregirlo
     AVISO  funciona, pero conviene revisarlo
   ============================================================================= */

SET NOCOUNT ON;

DECLARE @r TABLE (orden INT IDENTITY(1,1), chequeo VARCHAR(80), estado VARCHAR(5), detalle VARCHAR(300));

-- 1. Tablas del sistema nuevo
INSERT INTO @r (chequeo, estado, detalle)
SELECT 'Tabla ' + t.nombre,
       CASE WHEN OBJECT_ID('dbo.' + t.nombre, 'U') IS NULL THEN 'FALTA' ELSE 'OK' END,
       CASE WHEN OBJECT_ID('dbo.' + t.nombre, 'U') IS NULL THEN 'Ejecutar sql/siam_scripts.sql' ELSE '' END
FROM (VALUES
    ('SISTEMA_ROLES'), ('SISTEMA_USUARIO_ROL'), ('SISTEMA_USUARIO_ALMACEN'), ('CLIENTE_EXTENSION'),
    ('SISTEMA_TRASPASO_AUTORIZACION'), ('SISTEMA_TRASPASO_DET'), ('SISTEMA_TRASPASO_VENTA'),
    ('SISTEMA_PRODUCTO_AUDITORIA'), ('SISTEMA_DEVOLUCION_REGISTRO'), ('SISTEMA_AUDITORIA'),
    ('SISTEMA_PAGO_QR'), ('SISTEMA_USUARIO_KARDEX'), ('SISTEMA_ALMACEN_CONFIG'),
    ('SISTEMA_REPORTE'), ('SISTEMA_REPORTE_MOD_AUTO'), ('SISTEMA_VENTA_REVISION'),
    ('SISTEMA_VENTA_ALMACEN')
) AS t (nombre);

-- 1b. Período de la clasificación en los reportes guardados (bloque 20)
INSERT INTO @r (chequeo, estado, detalle)
SELECT 'Columnas del período en SISTEMA_REPORTE',
       CASE WHEN COL_LENGTH('dbo.SISTEMA_REPORTE', 'CLASIF_DESDE') IS NULL THEN 'FALTA' ELSE 'OK' END,
       CASE WHEN COL_LENGTH('dbo.SISTEMA_REPORTE', 'CLASIF_DESDE') IS NULL THEN 'Ejecutar el bloque 20 de sql/siam_scripts.sql' ELSE '' END;

-- 1c. Opciones de los reportes guardados (bloque 22)
INSERT INTO @r (chequeo, estado, detalle)
SELECT 'Columnas de opciones en SISTEMA_REPORTE',
       CASE WHEN COL_LENGTH('dbo.SISTEMA_REPORTE', 'SOLO_CON_EXISTENCIA') IS NULL
              OR COL_LENGTH('dbo.SISTEMA_REPORTE', 'CLASIF_COD_SUC') IS NULL THEN 'FALTA' ELSE 'OK' END,
       CASE WHEN COL_LENGTH('dbo.SISTEMA_REPORTE', 'SOLO_CON_EXISTENCIA') IS NULL
              OR COL_LENGTH('dbo.SISTEMA_REPORTE', 'CLASIF_COD_SUC') IS NULL THEN 'Ejecutar el bloque 22 de sql/siam_scripts.sql' ELSE '' END;

-- 2. Roles
IF OBJECT_ID('dbo.SISTEMA_ROLES', 'U') IS NOT NULL
    INSERT INTO @r (chequeo, estado, detalle)
    SELECT 'Rol ' + r.nombre,
           CASE WHEN x.id IS NULL THEN 'FALTA' WHEN x.activo = 0 THEN 'AVISO' ELSE 'OK' END,
           CASE WHEN x.id IS NULL THEN 'Ejecutar sql/siam_scripts.sql' WHEN x.activo = 0 THEN 'El rol está desactivado' ELSE '' END
    FROM (VALUES ('Administrador'), ('Encargado de Almacen'), ('Vendedor'),
                 ('Revisor'), ('Cuenta QR'), ('Acceso al Kardex'),
                 ('Registro de Productos'), (N'Créditos'), (N'Reportes')) AS r (nombre)
    LEFT JOIN dbo.SISTEMA_ROLES x ON x.nombre = r.nombre;

-- 3. Reglas que cambiaron en bloques posteriores
INSERT INTO @r (chequeo, estado, detalle)
SELECT 'Traspaso EXTERNO permitido (CK_STA_TIPO)',
       CASE WHEN EXISTS (SELECT 1 FROM sys.check_constraints
                         WHERE name = 'CK_STA_TIPO' AND definition LIKE '%EXTERNO%') THEN 'OK' ELSE 'FALTA' END,
       'Bloque 14';
INSERT INTO @r (chequeo, estado, detalle)
SELECT 'Anulación de ventas (CK_STV_ANULADA)',
       CASE WHEN EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_STV_ANULADA') THEN 'OK' ELSE 'FALTA' END,
       'Bloque 8';
INSERT INTO @r (chequeo, estado, detalle)
SELECT 'Estados de salidas (CK_STA_ESTADO)',
       CASE WHEN EXISTS (SELECT 1 FROM sys.check_constraints
                         WHERE name = 'CK_STA_ESTADO' AND definition LIKE '%COMPLETADO%') THEN 'OK' ELSE 'FALTA' END,
       'Bloque 11';

-- 4. (La búsqueda de productos usa LIKE: no necesita Full-Text)

-- 5. Primer administrador
IF OBJECT_ID('dbo.SISTEMA_USUARIO_ROL', 'U') IS NOT NULL
BEGIN
    DECLARE @admins INT, @lista VARCHAR(300);
    SELECT @admins = COUNT(*)
    FROM dbo.SISTEMA_USUARIO_ROL ur
    JOIN dbo.SISTEMA_ROLES r ON r.id = ur.id_rol AND r.nombre = 'Administrador'
    JOIN dbo.USUARIO u ON u.COD_USU = ur.cod_usu
    JOIN dbo.SUCURSAL s ON s.COD_SUC = u.COD_SUC
    WHERE u.baja = '0' AND s.COD_EMP = '001';

    SET @lista = STUFF((SELECT ', ' + u.ALIAS
                        FROM dbo.SISTEMA_USUARIO_ROL ur
                        JOIN dbo.SISTEMA_ROLES r ON r.id = ur.id_rol AND r.nombre = 'Administrador'
                        JOIN dbo.USUARIO u ON u.COD_USU = ur.cod_usu
                        JOIN dbo.SUCURSAL s ON s.COD_SUC = u.COD_SUC
                        WHERE u.baja = '0' AND s.COD_EMP = '001'
                        FOR XML PATH('')), 1, 2, '');

    INSERT INTO @r (chequeo, estado, detalle)
    VALUES ('Al menos un Administrador activo de la empresa 001',
            CASE WHEN @admins > 0 THEN 'OK' ELSE 'FALTA' END,
            CASE WHEN @admins > 0 THEN @lista ELSE 'Ejecutar sql/admin_inicial.sql' END);
END

-- 6. Almacenes
IF OBJECT_ID('dbo.SISTEMA_ALMACEN_CONFIG', 'U') IS NOT NULL
BEGIN
    INSERT INTO @r (chequeo, estado, detalle)
    SELECT 'Configuración de almacenes cargada',
           CASE WHEN COUNT(*) > 0 THEN 'OK' ELSE 'AVISO' END,
           CAST(COUNT(*) AS VARCHAR(10)) + ' almacenes; '
           + CAST(ISNULL(SUM(CAST(TRASPASO_INTERNO AS INT)), 0) AS VARCHAR(10)) + ' con traspaso interno, '
           + CAST(ISNULL(SUM(CAST(TRASPASO_EXTERNO AS INT)), 0) AS VARCHAR(10)) + ' con traspaso externo'
    FROM dbo.SISTEMA_ALMACEN_CONFIG;
END

INSERT INTO @r (chequeo, estado, detalle)
SELECT 'Almacén principal MOTOR ZONE (00011)',
       CASE WHEN EXISTS (SELECT 1 FROM dbo.SUCURSAL WHERE COD_SUC = '00011' AND COD_EMP = '001') THEN 'OK' ELSE 'FALTA' END,
       'Toda venta descuenta stock de este almacén';

-- 7. Usuario de la aplicación
INSERT INTO @r (chequeo, estado, detalle)
SELECT 'Usuario de la aplicación siam_user en esta base',
       CASE WHEN DATABASE_PRINCIPAL_ID('siam_user') IS NULL THEN 'FALTA'
            WHEN IS_ROLEMEMBER('db_owner', 'siam_user') = 1 THEN 'OK'
            ELSE 'AVISO' END,
       CASE WHEN DATABASE_PRINCIPAL_ID('siam_user') IS NULL
                 THEN 'CREATE USER siam_user FOR LOGIN siam_user; ALTER ROLE db_owner ADD MEMBER siam_user;'
            WHEN IS_ROLEMEMBER('db_owner', 'siam_user') = 1 THEN ''
            ELSE 'Existe pero no es db_owner' END;

SELECT chequeo, estado, detalle FROM @r ORDER BY
    CASE estado WHEN 'FALTA' THEN 0 WHEN 'AVISO' THEN 1 ELSE 2 END, orden;

SELECT SUM(CASE WHEN estado = 'FALTA' THEN 1 ELSE 0 END) AS faltan,
       SUM(CASE WHEN estado = 'AVISO' THEN 1 ELSE 0 END) AS avisos,
       SUM(CASE WHEN estado = 'OK'    THEN 1 ELSE 0 END) AS ok
FROM @r;
GO
