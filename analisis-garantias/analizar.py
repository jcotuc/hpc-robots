"""
Robot Análisis de garantías → sugerencia para logística en hpc-garantias (Supabase kkzo).

Por cada solicitud nueva (record_status NUE, sin analizar):
  1. Baja sus fotos y saca la huella: pHash (normal y en espejo) + puntos ORB (cache local).
  2. Compara contra las fotos de las demás solicitudes de los últimos DIAS_HISTORIAL días:
       pHash ≤ 5                       → misma foto (también con filtro, brillo, WhatsApp o espejo)
       ORB ≥ 150 coincidencias, ≥ 60 % → recorte/zoom de la misma foto
       ORB ≥ 80                        → misma escena (revisar)
     Probado con fotos reales (dic-2026): trampas 783–2379 coincidencias, tomas nuevas 4–33.
     pHash se compara contra TODO el historial; ORB (más lento) solo contra fotos del MISMO SKU
     (ORB_TODOS=1 en .env para compararlo contra todo).
  3. (Opcional) IA local con Ollama (OLLAMA_MODEL, p. ej. qwen2.5vl:7b): ¿óxido, desgaste excesivo, roto?
  4. Guarda ia_duplicados / ia_foto / ia_analizado_at. La APP arma la sugerencia (NDC / CXG / No aplica / Revisar)
     junto con la descripción del asesor. Logística decide: el robot NUNCA cambia record_status.

Uso (PowerShell, en esta carpeta):
  py analizar.py                     corrida normal (lo que hace la tarea programada)
  py analizar.py --solo 16845,13456  solo esas solicitudes (las vuelve a analizar aunque ya estén)
  py analizar.py --listar            muestra qué tomaría. No baja ni escribe nada
  py analizar.py --historial         carga la huella de las fotos de los últimos DIAS_HISTORIAL días (1.ª vez)
  py analizar.py --sin-ia            solo duplicados, sin Ollama
"""
import argparse
import base64
import hashlib
import json
import logging
import os
import socket
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

RAIZ = Path(__file__).resolve().parent
for _s in (sys.stdout, sys.stderr):  # emojis aunque la consola/log sea cp1252
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
LOGS = RAIZ / "logs"
CACHE = RAIZ / "cache"
LOGS.mkdir(exist_ok=True)
CACHE.mkdir(exist_ok=True)
HOY = datetime.now().strftime("%Y-%m-%d")
logging.basicConfig(
    level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S",
    handlers=[logging.FileHandler(LOGS / f"detalle-{HOY}.log", encoding="utf-8"), logging.StreamHandler(sys.stdout)],
)
log = logging.getLogger("analisis")
CANDADO = RAIZ / ".analisis.lock"

# Cortes (probados en pruebas-vision, dic-2026)
PHASH_DUP = 5
ORB_RECORTE, ORB_RATIO = 150, 0.6
ORB_REVISAR = 80
ANCHO_ORB = 1000


# ---------- .env ----------
def leer_env():
    ruta = RAIZ / ".env"
    if not ruta.exists():
        sys.exit("❌ Falta .env (copia .env.example como .env y llénalo)")
    for linea in ruta.read_text(encoding="utf-8-sig").splitlines():
        linea = linea.strip()
        if not linea or linea.startswith("#") or "=" not in linea:
            continue
        k, v = linea.split("=", 1)
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"":
            v = v[1:-1]
        os.environ.setdefault(k.strip(), v)


# ---------- Supabase (REST, sin librerías extra) ----------
class Supa:
    def __init__(self, url, key):
        self.url = (url or "").rstrip("/")
        self.key = key or ""

    def _req(self, metodo, ruta, cuerpo=None, prefer=None, timeout=120):
        h = {"apikey": self.key, "Authorization": f"Bearer {self.key}", "Content-Type": "application/json"}
        if prefer:
            h["Prefer"] = prefer
        data = json.dumps(cuerpo, default=str).encode() if cuerpo is not None else None
        req = urllib.request.Request(f"{self.url}/rest/v1/{ruta}", data=data, method=metodo, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                txt = r.read().decode("utf-8")
                return json.loads(txt) if txt.strip() else None
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"Supabase {metodo} {ruta.split('?')[0]}: HTTP {e.code} {e.read().decode('utf-8', 'ignore')[:300]}")

    def get(self, ruta):
        return self._req("GET", ruta)

    def get_todo(self, ruta, lote=1000):
        filas, desde = [], 0
        sep = "&" if "?" in ruta else "?"
        while True:
            parte = self.get(f"{ruta}{sep}limit={lote}&offset={desde}") or []
            filas += parte
            if len(parte) < lote:
                return filas
            desde += lote

    def post(self, ruta, cuerpo, prefer="return=minimal"):
        return self._req("POST", ruta, cuerpo, prefer)

    def patch(self, ruta, cuerpo):
        return self._req("PATCH", ruta, cuerpo, "return=minimal")


def version_repo():
    """Commit de git de esta PC (igual que shared/version.mjs): lee .git directo, sin abrir git."""
    try:
        git = RAIZ.parent / ".git"
        head = (git / "HEAD").read_text(encoding="utf-8").strip()
        if not head.startswith("ref:"):
            return head[:7]
        ref = head[4:].strip()
        suelto = git / ref
        if suelto.exists():
            return suelto.read_text(encoding="utf-8").strip()[:7]
        for l in (git / "packed-refs").read_text(encoding="utf-8").splitlines():
            if l.endswith(" " + ref):
                return l[:7]
    except Exception:
        pass
    return None


# ---------- Monitor (dungeon, Supabase kkzo) — mismo protocolo que shared/monitor.mjs ----------
class Monitor:
    def __init__(self, robot, intervalo_seg, activo=True):
        self.robot = robot
        self.intervalo = intervalo_seg
        self.pc = (os.environ.get("ROBOT_PC") or socket.gethostname()).strip().upper()
        self.centro = os.environ.get("ROBOT_CENTRO", "Nodus").strip()
        url = os.environ.get("MONITOR_SUPABASE_URL", "")
        key = os.environ.get("MONITOR_SUPABASE_KEY", "")
        self.token = os.environ.get("MONITOR_TOKEN", "").strip()
        self.on = bool(activo and url and key and os.environ.get("MONITOR_APAGADO") != "1")
        self.sb = Supa(url, key)
        self.avisado = False
        self.version = version_repo()

    def _enviar(self, tipo, body):
        if not self.on:
            return
        try:
            if self.token:
                self.sb.post("rpc/robot_reportar", {"p_token": self.token, "p_tipo": tipo, "p_datos": body})
            elif tipo == "estado":
                self.sb.post("robot_status?on_conflict=robot,pc", body, "resolution=merge-duplicates,return=minimal")
            else:
                self.sb.post("robot_eventos", body)
        except Exception as e:  # el monitor nunca detiene al robot
            if not self.avisado:
                self.avisado = True
                log.info(f"   [monitor] no se pudo reportar: {e}")

    def estado(self, est, detalle=None, error=None):
        body = {"robot": self.robot, "pc": self.pc, "estado": est, "detalle": (detalle or "")[:500] or None,
                "llamada": None, "intervalo_seg": self.intervalo, "centro": self.centro}
        if self.version:
            body["version"] = self.version
        if error is not None:
            body["ultimo_error"] = str(error)[:500]
        self._enviar("estado", body)

    def evento(self, tipo, mensaje):
        self._enviar("evento", {"robot": self.robot, "pc": self.pc, "tipo": tipo, "llamada": None,
                                "mensaje": str(mensaje)[:500], "centro": self.centro})


# ---------- Fotos: descarga, pHash y ORB ----------
def _cv():
    import cv2  # noqa: import tardío para que --listar funcione sin OpenCV
    import numpy as np
    return cv2, np


def bajar(url, timeout=60):
    """Bytes de la foto (cache local). 404/400 = no existe (permanente)."""
    latido()
    archivo = CACHE / (hashlib.sha1(url.encode()).hexdigest() + ".img")
    if archivo.exists():
        return archivo.read_bytes()
    req = urllib.request.Request(url, headers={"User-Agent": "hpc-robots/analisis-garantias"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        datos = r.read()
    archivo.write_bytes(datos)
    return datos


def formato(datos):
    """Qué es realmente el archivo (para el log cuando no se puede leer)."""
    c = datos[:32]
    if b"ftyp" in c[:12]:
        return "HEIC/AVIF/video (" + c[8:12].decode("ascii", "ignore") + ")"
    if c.lstrip()[:1] == b"<":
        return "HTML (no es foto)"
    if not datos:
        return "vacío"
    return "desconocido " + c[:8].hex()


def abrir_pil(datos):
    """Abre la foto con Pillow (con HEIC si está pillow-heif). Error claro si no es imagen."""
    import io
    from PIL import Image, ImageOps
    try:
        from pillow_heif import register_heif_opener
        register_heif_opener()
    except Exception:
        pass
    try:
        return ImageOps.exif_transpose(Image.open(io.BytesIO(datos))).convert("RGB")
    except Exception:
        raise FotoIlegible(f"no es una imagen legible ({formato(datos)})")


class FotoIlegible(Exception):
    """La foto existe pero no se puede leer (video, HEIC sin soporte, HTML...). No se reintenta."""


def huella(datos):
    """pHash normal y en espejo (hex) a partir de los bytes."""
    import imagehash
    from PIL import Image
    img = abrir_pil(datos)
    return str(imagehash.phash(img)), str(imagehash.phash(img.transpose(Image.FLIP_LEFT_RIGHT)))


def latido():
    """Mantiene vivo el candado mientras la corrida trabaja (historial largo, IA lenta)."""
    try:
        os.utime(CANDADO, None)
    except Exception:
        pass


def ham(a, b):
    return bin(int(a, 16) ^ int(b, 16)).count("1")


_orb_mem = {}


def orb(url, datos=None):
    """Puntos ORB de la foto y de su espejo (cache en disco .npz y en memoria)."""
    if url in _orb_mem:
        return _orb_mem[url]
    cv2, np = _cv()
    archivo = CACHE / (hashlib.sha1(url.encode()).hexdigest() + ".npz")
    if archivo.exists():
        z = np.load(archivo)
        r = {"n": (z["pn"], z["dn"]), "e": (z["pe"], z["de"])}
    else:
        datos = datos if datos is not None else bajar(url)
        img = cv2.imdecode(np.frombuffer(datos, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
        if img is None:   # HEIC u otro formato que OpenCV no abre: pasar por Pillow
            img = cv2.cvtColor(np.array(abrir_pil(datos)), cv2.COLOR_RGB2GRAY)
        h, w = img.shape
        if w > ANCHO_ORB:
            img = cv2.resize(img, (ANCHO_ORB, int(h * ANCHO_ORB / w)))
        det = cv2.ORB_create(2000)
        r = {}
        for clave, im in (("n", img), ("e", cv2.flip(img, 1))):
            kp, de = det.detectAndCompute(im, None)
            pts = np.float32([k.pt for k in kp]) if kp else np.zeros((0, 2), np.float32)
            de = de if de is not None else np.zeros((0, 32), np.uint8)
            r[clave] = (pts, de)
        np.savez_compressed(archivo, pn=r["n"][0], dn=r["n"][1], pe=r["e"][0], de=r["e"][1])
    _orb_mem[url] = r
    return r


_bf = None


def coincidencias(a, b):
    """(inliers, consistencia) entre dos juegos (pts, desc)."""
    global _bf
    cv2, np = _cv()
    (pa, da), (pb, db) = a, b
    if len(da) < 10 or len(db) < 10:
        return 0, 0.0
    if _bf is None:
        _bf = cv2.BFMatcher(cv2.NORM_HAMMING)
    m = _bf.knnMatch(da, db, k=2)
    buenos = [x[0] for x in m if len(x) == 2 and x[0].distance < 0.75 * x[1].distance]
    if len(buenos) < 10:
        return len(buenos), 0.0
    sa = np.float32([pa[x.queryIdx] for x in buenos])
    sb = np.float32([pb[x.trainIdx] for x in buenos])
    _, mask = cv2.findHomography(sa, sb, cv2.RANSAC, 5.0)
    inl = int(mask.sum()) if mask is not None else 0
    return inl, inl / len(buenos)


def comparar(nueva, otra, orb_todos=False):
    """Compara la foto nueva contra una del historial. Devuelve dict del duplicado o None."""
    d_norm = ham(nueva["phash"], otra["phash"])
    d_esp = ham(nueva["phash_espejo"], otra["phash"])
    if min(d_norm, d_esp) <= PHASH_DUP:
        return {"tipo": "misma foto" + (" (espejo)" if d_esp < d_norm else ""), "phash": min(d_norm, d_esp), "orb": None}
    if not orb_todos and (nueva.get("sku") or "").upper() != (otra.get("sku") or "").upper():
        return None
    try:
        o_nueva, o_otra = orb(nueva["url"]), orb(otra["url"])
    except Exception as e:
        log.info(f"   ⚠ ORB {otra['url'][-40:]}: {e}")
        return None
    mejor = max(((*coincidencias(o_nueva[k], o_otra["n"]), k) for k in ("n", "e")), key=lambda t: t[0])
    inl, ratio, k = mejor
    espejo = " (espejo)" if k == "e" else ""
    if inl >= ORB_RECORTE and ratio >= ORB_RATIO:
        return {"tipo": "recorte/zoom de la misma foto" + espejo, "phash": min(d_norm, d_esp), "orb": inl}
    if inl >= ORB_REVISAR:
        return {"tipo": "misma escena (revisar)" + espejo, "phash": min(d_norm, d_esp), "orb": inl}
    return None


# ---------- IA local (Ollama) ----------
PROMPT_IA = """Eres inspector de garantías en un centro de servicio de herramientas eléctricas y manuales.
Mira las fotos de UNA herramienta que un cliente reclama en garantía. Responde SOLO un JSON:
{"oxido": true|false, "desgaste": true|false, "roto": true|false, "nota": "máx 20 palabras en español"}
- oxido: hay óxido o corrosión visible (manchas naranja/café en metal).
- desgaste: desgaste EXCESIVO por uso (piezas gastadas, muy sucia, maltrato evidente). Suciedad leve o polvo NO cuenta.
- roto: carcasa, cable, mango o pieza quebrada, partida o golpeada.
Si no se ve claro, pon false. No inventes."""


def jpg_reducida(datos, lado=1024):
    import io
    img = abrir_pil(datos)
    img.thumbnail((lado, lado))
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=85)
    return base64.b64encode(buf.getvalue()).decode()


def revisar_ia(fotos_bytes):
    modelo = os.environ.get("OLLAMA_MODEL", "").strip()
    url = os.environ.get("OLLAMA_URL", "http://localhost:11434").rstrip("/")
    cuerpo = {"model": modelo, "stream": False, "format": "json", "options": {"temperature": 0},
              "messages": [{"role": "user", "content": PROMPT_IA, "images": [jpg_reducida(b) for b in fotos_bytes[:4]]}]}
    req = urllib.request.Request(f"{url}/api/chat", data=json.dumps(cuerpo).encode(), method="POST",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=int(os.environ.get("OLLAMA_TIMEOUT_SEG", "300"))) as r:
        txt = json.loads(r.read().decode("utf-8"))["message"]["content"]
    j = json.loads(txt)
    return {"oxido": bool(j.get("oxido")), "desgaste": bool(j.get("desgaste")), "roto": bool(j.get("roto")),
            "nota": str(j.get("nota") or "")[:200], "modelo": modelo}


# ---------- Historial ----------
def cargar_historial(sb, dias):
    desde = (datetime.now(timezone.utc) - timedelta(days=dias)).strftime("%Y-%m-%dT%H:%M:%SZ")  # sin "+": en la URL se vuelve espacio
    filas = sb.get_todo(f"garantias_fotos?select=garantia_id,url,phash,phash_espejo,garantias_manuales(sku_reportado)"
                        f"&created_at=gte.{desde}&order=id")
    for f in filas:
        f["sku"] = ((f.pop("garantias_manuales", None) or {}).get("sku_reportado") or "").strip()
    log.info(f"Historial: {len(filas)} fotos de los últimos {dias} días")
    return filas


def guardar_huella(sb, garantia_id, url, ph, phe):
    sb.post("garantias_fotos?on_conflict=garantia_id,url",
            {"garantia_id": garantia_id, "url": url, "phash": ph, "phash_espejo": phe},
            "resolution=ignore-duplicates,return=minimal")


def correlativos(sb, ids):
    if not ids:
        return {}
    filas = sb.get(f"garantias_manuales?select=id,correlativo&id=in.({','.join(ids)})") or []
    return {f["id"]: f["correlativo"] for f in filas}


# ---------- Análisis de una solicitud ----------
def analizar(sb, g, historial, usar_ia):
    fotos = [u for u in (g.get("datos_adjuntos") or []) if u]
    dups, errores, bytes_ia, nuevas = [], [], [], []
    for url in fotos:
        try:
            datos = bajar(url)
            ph, phe = huella(datos)
            orb(url, datos)
        except urllib.error.HTTPError as e:
            errores.append(f"foto no disponible (HTTP {e.code})")
            continue
        except FotoIlegible as e:
            errores.append(f"foto {len(errores) + 1}: {e}")
            continue
        except Exception as e:   # red (SSL, timeout…): se reintenta en la próxima corrida
            raise RuntimeError(f"no se pudo bajar una foto: {e}")
        bytes_ia.append(datos)
        nueva = {"garantia_id": g["id"], "url": url, "phash": ph, "phash_espejo": phe, "sku": (g.get("sku_reportado") or "").strip()}
        nuevas.append(nueva)
        for otra in historial:
            if otra["garantia_id"] == g["id"]:
                continue   # fotos de la misma solicitud: pueden parecerse, no es fraude
            r = comparar(nueva, otra, os.environ.get("ORB_TODOS") == "1")
            if r:
                dups.append({"garantia_id": otra["garantia_id"], "foto": url, "foto_otra": otra["url"], **r})

    # Una entrada por cada (foto, otra solicitud): la más fuerte
    mejores = {}
    for d in dups:
        clave = (d["foto"], d["garantia_id"])
        fuerza = 10000 if d["orb"] is None else d["orb"]
        if clave not in mejores or fuerza > mejores[clave][0]:
            mejores[clave] = (fuerza, d)
    dups = [d for _, d in mejores.values()]
    corr = correlativos(sb, sorted({d["garantia_id"] for d in dups}))
    for d in dups:
        d["correlativo"] = corr.get(d["garantia_id"])

    ia, ia_err = None, None
    if usar_ia and bytes_ia:
        latido()
        try:
            ia = revisar_ia(bytes_ia)
        except Exception as e:
            ia_err = f"IA: {e}"
            log.info(f"   ⚠ {ia_err}")

    for n in nuevas:
        guardar_huella(sb, g["id"], n["url"], n["phash"], n["phash_espejo"])
        historial.append(n)   # las siguientes solicitudes de esta corrida también se comparan contra estas
    error = "; ".join(errores + ([ia_err] if ia_err else [])) or None
    sb.patch(f"garantias_manuales?id=eq.{g['id']}", {
        "ia_analizado_at": datetime.now(timezone.utc).isoformat(),
        "ia_duplicados": dups or None,
        "ia_foto": ia,
        "ia_error": error,
    })
    return dups, ia, error


def cargar_historial_inicial(sb, dias):
    """--historial: huella de las fotos ya existentes (no marca nada como analizado)."""
    desde = (datetime.now(timezone.utc) - timedelta(days=dias)).strftime("%Y-%m-%dT%H:%M:%SZ")  # sin "+": en la URL se vuelve espacio
    filas = sb.get_todo(f"garantias_manuales?select=id,correlativo,datos_adjuntos&deleted=is.false&created_at=gte.{desde}&order=created_at")
    ya = {(f["garantia_id"], f["url"]) for f in cargar_historial(sb, dias)}
    hechas = 0
    for g in filas:
        for url in g.get("datos_adjuntos") or []:
            if not url or (g["id"], url) in ya:
                continue
            try:
                datos = bajar(url)
                ph, phe = huella(datos)
                orb(url, datos)
                guardar_huella(sb, g["id"], url, ph, phe)
                hechas += 1
                if hechas % 50 == 0:
                    log.info(f"   {hechas} fotos…")
            except Exception as e:
                log.info(f"   ⚠ #{g.get('correlativo')} {url[-40:]}: {e}")
    log.info(f"✅ Historial listo: {hechas} fotos nuevas con huella ({len(filas)} solicitudes revisadas)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--solo", help="correlativos separados por coma")
    ap.add_argument("--listar", action="store_true")
    ap.add_argument("--historial", action="store_true")
    ap.add_argument("--sin-ia", action="store_true")
    a = ap.parse_args()

    leer_env()
    sb = Supa(os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_ANON_KEY"))
    dias = int(os.environ.get("DIAS_HISTORIAL", "120"))
    maximo = int(os.environ.get("MAX_POR_CORRIDA", "30"))
    usar_ia = not a.sin_ia and bool(os.environ.get("OLLAMA_MODEL", "").strip())

    # El candado se "toca" en cada foto/solicitud: solo se da por muerto si nadie lo toca en 20 min
    if CANDADO.exists() and time.time() - CANDADO.stat().st_mtime < 1200:
        log.info("Otra corrida está activa (.analisis.lock). Salgo.")
        return
    CANDADO.write_text(str(os.getpid()))
    mon = Monitor("analisis-garantias", int(os.environ.get("INTERVALO_SEG", "300")), activo=not a.listar)
    try:
        if a.historial:
            mon.estado("trabajando", "Cargando huellas del historial")
            cargar_historial_inicial(sb, dias)
            mon.estado("ok", "Historial cargado")
            return

        campos = "id,correlativo,codigo_cliente,sku_reportado,datos_adjuntos,created_at"
        if a.solo:
            lista = ",".join(x.strip() for x in a.solo.split(",") if x.strip())
            pend = sb.get(f"garantias_manuales?select={campos}&correlativo=in.({lista})&order=created_at")
        else:
            pend = sb.get(f"garantias_manuales?select={campos}&ia_analizado_at=is.null&deleted=is.false"
                          f"&record_status=eq.NUE&order=created_at&limit={maximo}")
        pend = pend or []
        log.info(f"Por analizar: {len(pend)}" + (f" · IA {os.environ.get('OLLAMA_MODEL')}" if usar_ia else " · sin IA"))
        if a.listar:
            for g in pend:
                log.info(f"   #{g['correlativo']} {g['codigo_cliente']} SKU {g['sku_reportado']} · {len(g.get('datos_adjuntos') or [])} foto(s)")
            return
        if not pend:
            mon.estado("esperando", "Sin solicitudes por analizar")
            return

        historial = cargar_historial(sb, dias)
        ok = err = con_dup = 0
        for g in pend:
            mon.estado("trabajando", f"Solicitud #{g['correlativo']}")
            t = time.time()
            try:
                dups, ia, error = analizar(sb, g, historial, usar_ia)
                ok += 1
                txt = f"#{g['correlativo']}: {len(g.get('datos_adjuntos') or [])} foto(s)"
                if dups:
                    con_dup += 1
                    txt += " · ⚠ DUPLICADA de " + ", ".join(sorted({f"#{d['correlativo']}" for d in dups}))
                    mon.evento("garantia_duplicada", txt)
                if ia:
                    señales = [k for k in ("oxido", "desgaste", "roto") if ia.get(k)]
                    txt += f" · IA: {', '.join(señales) if señales else 'sin señales'}"
                if error:
                    txt += f" · {error}"
                log.info(f"   ✓ {txt} ({time.time() - t:.0f}s)")
            except Exception as e:
                err += 1
                log.info(f"   ✗ #{g['correlativo']}: {e}")
                try:
                    sb.patch(f"garantias_manuales?id=eq.{g['id']}", {"ia_error": str(e)[:300]})
                except Exception:
                    pass
        resumen = f"{ok} analizadas · {con_dup} con foto repetida · {err} con error"
        log.info(f"✅ {resumen}")
        mon.estado("error" if err and not ok else "ok", resumen, error=None if not err else f"{err} con error")
    except Exception as e:
        log.info(f"❌ {e}")
        mon.estado("error", "Falló la corrida", error=e)
        raise
    finally:
        CANDADO.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
