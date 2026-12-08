#!/usr/bin/env python3
"""
Servidor Autónomo para GPS Náutico PWA + Cloudflare Tunnel HTTPS
Garante acesso seguro e direto do telemóvel para instalação PWA permanente offline.
"""

import io
import os
import re
import sys
import json
import time
import socket
import subprocess
import threading
from datetime import datetime
from http.server import HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse
import qrcode

DIR_WEB = Path(__file__).resolve().parent
PORTA = 8099
LOG_TUNNEL = Path("/tmp/cf_tunnel_gps.log")
FICHEIRO_LINK = Path("/home/luis/Secretária/LINK_GPS.txt")
FICHEIRO_QR = Path("/home/luis/Secretária/QRCODE_GPS.png")
FICHEIRO_MARCAS = DIR_WEB / "dados" / "marcas_sincronizadas.json"
FICHEIRO_PONTOS_SYNC = DIR_WEB / "dados_sync" / "pontos_novos.json"
FICHEIRO_DIARIO_LOCAL = DIR_WEB / "dados" / "diario_pesca.json"
FICHEIRO_DIARIO_SYNC = DIR_WEB / "dados_sync" / "diario_pesca.json"
FICHEIRO_BACKUP = DIR_WEB / "dados" / "backup_nautico.json"
PASTA_PESQUEIROS_WEB = DIR_WEB / "static" / "pesqueiros"
PASTA_PESQUEIROS_LOCAL = Path("/home/luis/Pesqueiros")
LOCK_MARCAS = threading.Lock()
LOCK_DIARIO = threading.Lock()
LOCK_TELEMETRIA = threading.Lock()
LOCK_TUNNEL = threading.Lock()

PROC_TUNNEL = None
URL_TUNNEL_ATUAL = None
ULTIMA_TELEMETRIA = {
    "gps": {
        "latitude": 37.1105,
        "longitude": -8.5680,
        "sog_nos": 0.0,
        "cog_graus": 0.0,
        "fonte": "servidor_local",
    },
    "sonda": {},
    "atualizado": datetime.now().isoformat(timespec="seconds"),
}


def obter_ips_locais():
    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        principal = s.getsockname()[0]
        s.close()
        if principal and principal not in ips and not principal.startswith("127."):
            ips.append(principal)
    except Exception:
        pass
    try:
        out = subprocess.check_output(["ip", "-4", "addr", "show"], text=True)
        for line in out.splitlines():
            line = line.strip()
            if line.startswith("inet ") and not line.startswith("inet 127."):
                ip = line.split()[1].split("/")[0]
                if ip not in ips:
                    ips.append(ip)
    except Exception:
        pass
    return ips or ["127.0.0.1"]


def listar_ficheiros_pesqueiros():
    vistos = {}
    for pasta in (PASTA_PESQUEIROS_WEB, PASTA_PESQUEIROS_LOCAL):
        if not pasta.is_dir():
            continue
        for f in pasta.glob("*.gpx"):
            if f.name not in vistos:
                vistos[f.name] = {
                    "nome": f.name,
                    "tamanho_kb": round(f.stat().st_size / 1024, 1),
                    "descricao": "Pesqueiros guardados no PC",
                }
    return sorted(vistos.values(), key=lambda x: x["nome"].lower())


def ler_marcas_sincronizadas():
    FICHEIRO_MARCAS.parent.mkdir(parents=True, exist_ok=True)
    ultima = None
    marcas = []
    if FICHEIRO_MARCAS.is_file():
        try:
            dados = json.loads(FICHEIRO_MARCAS.read_text(encoding="utf-8"))
            if isinstance(dados, dict) and isinstance(dados.get("marcas"), list):
                ultima = dados.get("ultima_atualizacao")
                marcas = list(dados["marcas"])
        except Exception:
            pass

    # Integrar também quaisquer marcas novas sincronizadas via GitHub (dados_sync/pontos_novos.json)
    if FICHEIRO_PONTOS_SYNC.is_file():
        try:
            dados_sync = json.loads(FICHEIRO_PONTOS_SYNC.read_text(encoding="utf-8"))
            pontos = dados_sync.get("pontos", []) if isinstance(dados_sync, dict) else []
            chaves_existentes = set()
            ids_existentes = set()
            for m in marcas:
                if not isinstance(m, dict):
                    continue
                if m.get("id") is not None:
                    ids_existentes.add(str(m["id"]))
                try:
                    chaves_existentes.add(f"{float(m['lat']):.5f}|{float(m['lon']):.5f}")
                except Exception:
                    pass
            for p in pontos:
                if not isinstance(p, dict):
                    continue
                pid = str(p.get("id")) if p.get("id") is not None else None
                try:
                    chave = f"{float(p['lat']):.5f}|{float(p['lon']):.5f}"
                except Exception:
                    continue
                if (pid and pid in ids_existentes) or (chave in chaves_existentes):
                    continue
                if pid:
                    ids_existentes.add(pid)
                chaves_existentes.add(chave)
                marcas.append(p)
        except Exception:
            pass

    return {"ultima_atualizacao": ultima, "marcas": marcas}


def gravar_marcas_sincronizadas(marcas):
    FICHEIRO_MARCAS.parent.mkdir(parents=True, exist_ok=True)
    agora = datetime.now().isoformat(timespec="seconds")
    conteudo = {
        "ultima_atualizacao": agora,
        "marcas": marcas,
    }
    tmp = FICHEIRO_MARCAS.with_suffix(".tmp")
    tmp.write_text(json.dumps(conteudo, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(FICHEIRO_MARCAS)
    return conteudo


def _ordenar_registos_diario(registos):
    return sorted(
        registos,
        key=lambda r: (str(r.get("data") or ""), str(r.get("hora") or ""), str(r.get("atualizadoEm") or "")),
        reverse=True,
    )


def ler_diario_unificado():
    ultima = None
    por_id = {}
    removidos = {}
    for ficheiro in (FICHEIRO_DIARIO_SYNC, FICHEIRO_DIARIO_LOCAL):
        if not ficheiro.is_file():
            continue
        try:
            dados = json.loads(ficheiro.read_text(encoding="utf-8"))
            if isinstance(dados, dict):
                ultima = ultima or dados.get("atualizado_em") or dados.get("ultima_atualizacao")
                lista = dados.get("registos", [])
                rem_ficheiro = dados.get("removidos", {})
                if isinstance(rem_ficheiro, dict):
                    for rid, ts in rem_ficheiro.items():
                        rid_s = str(rid)
                        ts_s = str(ts or "")
                        if ts_s > str(removidos.get(rid_s) or ""):
                            removidos[rid_s] = ts_s
            elif isinstance(dados, list):
                lista = dados
            else:
                lista = []
            for item in lista:
                if not isinstance(item, dict) or item.get("id") is None:
                    continue
                rid = str(item["id"])
                existente = por_id.get(rid)
                if not existente:
                    por_id[rid] = item
                else:
                    ts_novo = str(item.get("atualizadoEm") or "")
                    ts_ant = str(existente.get("atualizadoEm") or "")
                    if ts_novo > ts_ant:
                        por_id[rid] = item
        except Exception:
            pass
    for rid, ts_rem in list(removidos.items()):
        existente = por_id.get(rid)
        if existente and ts_rem >= str(existente.get("atualizadoEm") or ""):
            por_id.pop(rid, None)
    return {"ultima_atualizacao": ultima, "registos": _ordenar_registos_diario(list(por_id.values())), "removidos": removidos}


def gravar_diario_unificado(registos, removidos=None):
    ordenadas = _ordenar_registos_diario([r for r in registos if isinstance(r, dict) and r.get("id") is not None])
    agora = datetime.now().isoformat(timespec="seconds")
    conteudo = {
        "versao": 1,
        "atualizado_em": agora,
        "total": len(ordenadas),
        "registos": ordenadas,
        "removidos": removidos if isinstance(removidos, dict) else {},
    }
    texto = json.dumps(conteudo, ensure_ascii=False, indent=2)
    for destino in (FICHEIRO_DIARIO_LOCAL, FICHEIRO_DIARIO_SYNC):
        destino.parent.mkdir(parents=True, exist_ok=True)
        tmp = destino.with_suffix(".tmp")
        tmp.write_text(texto, encoding="utf-8")
        tmp.replace(destino)
    return conteudo


class ManipuladorGPS(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIR_WEB), **kwargs)

    def end_headers(self):
        # Cabeçalhos essenciais para Service Worker, PWA e CORS na rede local
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Cache-Control", "no-cache, must-revalidate")
        super().end_headers()

    def _enviar_json(self, status, payload):
        corpo = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(corpo)))
        self.end_headers()
        self.wfile.write(corpo)

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def _ler_json_corpo(self):
        tamanho = int(self.headers.get("Content-Length", "0"))
        bruto = self.rfile.read(tamanho) if tamanho > 0 else b"{}"
        return json.loads(bruto.decode("utf-8"))

    def _enviar_bytes(self, status, content_type, dados, extra_headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(dados)))
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(dados)

    def do_GET(self):
        parsed = urlparse(self.path)
        caminho = parsed.path
        params = parse_qs(parsed.query)

        if caminho == "/api/marcas":
            with LOCK_MARCAS:
                dados = ler_marcas_sincronizadas()
            self._enviar_json(200, {
                "ok": True,
                "ultima_atualizacao": dados.get("ultima_atualizacao"),
                "total": len(dados.get("marcas", [])),
                "marcas": dados.get("marcas", []),
            })
            return

        if caminho == "/api/diario":
            with LOCK_DIARIO:
                dados = ler_diario_unificado()
            self._enviar_json(200, {
                "ok": True,
                "ultima_atualizacao": dados.get("ultima_atualizacao"),
                "total": len(dados.get("registos", [])),
                "registos": dados.get("registos", []),
            })
            return

        if caminho == "/api/rede":
            ips = obter_ips_locais()
            host_pedido = self.headers.get("Host", "").split(":")[0]
            ip_recomendado = ips[0]
            if host_pedido and host_pedido not in ("localhost", "127.0.0.1") and not host_pedido.endswith(".trycloudflare.com"):
                ip_recomendado = host_pedido
            url_local = f"http://{ip_recomendado}:{PORTA}/"
            url_tunnel = garantir_tunnel_ativo(aguardar_segundos=5)
            tunnel_ativo = tunnel_esta_vivo() and bool(url_tunnel)
            url_principal = url_tunnel if tunnel_ativo else url_local
            self._enviar_json(200, {
                "sucesso": True,
                "ip_principal": ip_recomendado,
                "todos_ips": ips,
                "porta": PORTA,
                "tunnel_ativo": tunnel_ativo,
                "url_local": url_local,
                "url_tunnel": url_tunnel if tunnel_ativo else None,
                "url_principal": url_principal,
                "url_qrcode": "/api/qrcode",
            })
            return

        if caminho == "/api/qrcode":
            ips = obter_ips_locais()
            url_local = f"http://{ips[0]}:{PORTA}/"
            modo = (params.get("modo") or ["auto"])[0].lower()
            url_param = (params.get("url") or [None])[0]
            if url_param:
                alvo = url_param
            elif modo == "local":
                alvo = url_local
            else:
                url_tunnel = garantir_tunnel_ativo(aguardar_segundos=5)
                alvo = url_tunnel if (tunnel_esta_vivo() and url_tunnel) else url_local
            qr = qrcode.QRCode(box_size=10, border=2)
            qr.add_data(alvo)
            qr.make(fit=True)
            img = qr.make_image(fill_color="black", back_color="white")
            buf = io.BytesIO()
            img.save(buf, format="PNG")
            self._enviar_bytes(200, "image/png", buf.getvalue())
            return

        if caminho == "/api/maritimo/telemetria":
            with LOCK_TELEMETRIA:
                payload = json.loads(json.dumps(ULTIMA_TELEMETRIA))
            self._enviar_json(200, payload)
            return

        if caminho == "/api/pesqueiros_lista":
            ficheiros = listar_ficheiros_pesqueiros()
            self._enviar_json(200, {"sucesso": True, "ficheiros": ficheiros})
            return

        if caminho == "/api/pesqueiros_gpx":
            nome = unquote((params.get("ficheiro") or ["viegas novogps.gpx"])[0])
            nome_limpo = Path(nome).name
            alvo = None
            for pasta in (PASTA_PESQUEIROS_WEB, PASTA_PESQUEIROS_LOCAL):
                candidato = pasta / nome_limpo
                if candidato.is_file():
                    alvo = candidato
                    break
            if not alvo:
                self._enviar_json(404, {"sucesso": False, "erro": "Ficheiro GPX não encontrado"})
                return
            self._enviar_bytes(
                200,
                "application/gpx+xml; charset=utf-8",
                alvo.read_bytes(),
                {"Content-Disposition": f'attachment; filename="{nome_limpo}"'},
            )
            return

        if caminho == "/api/restaurar_nautico":
            if not FICHEIRO_BACKUP.is_file():
                self._enviar_json(404, {"sucesso": False, "erro": "Ainda não existe backup guardado neste PC."})
                return
            try:
                dados = json.loads(FICHEIRO_BACKUP.read_text(encoding="utf-8"))
                self._enviar_json(200, {"sucesso": True, "dados": dados})
            except Exception as exc:
                self._enviar_json(500, {"sucesso": False, "erro": f"Erro ao ler backup: {exc}"})
            return

        super().do_GET()

    def do_POST(self):
        caminho = urlparse(self.path).path

        if caminho in ("/api/maritimo/submit/gps", "/api/gps_sync"):
            try:
                payload = self._ler_json_corpo()
            except Exception as exc:
                self._enviar_json(400, {"sucesso": False, "erro": f"JSON inválido: {exc}"})
                return
            with LOCK_TELEMETRIA:
                ULTIMA_TELEMETRIA["gps"] = {
                    "latitude": payload.get("latitude"),
                    "longitude": payload.get("longitude"),
                    "sog_nos": payload.get("sog_nos", payload.get("sog", 0.0)),
                    "cog_graus": payload.get("cog_graus", payload.get("cog", 0.0)),
                    "fonte": payload.get("fonte", "mobile_gps"),
                }
                ULTIMA_TELEMETRIA["atualizado"] = datetime.now().isoformat(timespec="seconds")
            self._enviar_json(200, {"sucesso": True})
            return

        if caminho == "/api/backup_nautico":
            try:
                payload = self._ler_json_corpo()
            except Exception as exc:
                self._enviar_json(400, {"sucesso": False, "erro": f"JSON inválido: {exc}"})
                return
            if not isinstance(payload, dict):
                self._enviar_json(400, {"sucesso": False, "erro": "Payload inválido"})
                return
            FICHEIRO_BACKUP.parent.mkdir(parents=True, exist_ok=True)
            payload["servidor_guardado_em"] = datetime.now().isoformat(timespec="seconds")
            tmp = FICHEIRO_BACKUP.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            tmp.replace(FICHEIRO_BACKUP)
            self._enviar_json(200, {"sucesso": True, "servidor_guardado_em": payload["servidor_guardado_em"]})
            return

        if caminho == "/api/diario":
            try:
                payload = self._ler_json_corpo()
            except Exception as exc:
                self._enviar_json(400, {"ok": False, "erro": f"JSON inválido: {exc}"})
                return

            recebidas = payload.get("registos", []) if isinstance(payload, dict) else payload
            if not isinstance(recebidas, list):
                self._enviar_json(400, {"ok": False, "erro": "Campo 'registos' deve ser uma lista"})
                return

            with LOCK_DIARIO:
                atual = ler_diario_unificado()
                por_id = {str(r["id"]): r for r in atual.get("registos", []) if isinstance(r, dict) and r.get("id") is not None}
                removidos = dict(atual.get("removidos") or {})
                rem_recebidos = payload.get("removidos", {}) if isinstance(payload, dict) else {}
                if isinstance(rem_recebidos, dict):
                    for rid, ts in rem_recebidos.items():
                        rid_s = str(rid)
                        ts_s = str(ts or datetime.now().isoformat(timespec="seconds"))
                        if ts_s > str(removidos.get(rid_s) or ""):
                            removidos[rid_s] = ts_s
                for item in recebidas:
                    if not isinstance(item, dict) or item.get("id") is None:
                        continue
                    rid = str(item["id"])
                    ts_item = str(item.get("atualizadoEm") or "")
                    if rid in removidos and str(removidos[rid]) >= ts_item:
                        continue
                    if rid in removidos and ts_item > str(removidos[rid]):
                        removidos.pop(rid, None)
                    existente = por_id.get(rid)
                    if not existente or ts_item >= str(existente.get("atualizadoEm") or ""):
                        por_id[rid] = item
                for rid, ts_rem in list(removidos.items()):
                    existente = por_id.get(rid)
                    if existente and str(ts_rem) >= str(existente.get("atualizadoEm") or ""):
                        por_id.pop(rid, None)
                guardado = gravar_diario_unificado(list(por_id.values()), removidos)

            self._enviar_json(200, {
                "ok": True,
                "ultima_atualizacao": guardado["atualizado_em"],
                "total": guardado["total"],
                "recebidas": len(recebidas),
            })
            return

        if caminho != "/api/marcas":
            self._enviar_json(404, {"ok": False, "erro": "Rota não encontrada"})
            return

        try:
            payload = self._ler_json_corpo()
        except Exception as exc:
            self._enviar_json(400, {"ok": False, "erro": f"JSON inválido: {exc}"})
            return

        recebidas = payload.get("marcas", []) if isinstance(payload, dict) else payload
        if not isinstance(recebidas, list):
            self._enviar_json(400, {"ok": False, "erro": "Campo 'marcas' deve ser uma lista"})
            return

        with LOCK_MARCAS:
            atual = ler_marcas_sincronizadas()
            existentes = list(atual.get("marcas", []))
            indice_por_id = {}
            for idx, item in enumerate(existentes):
                if isinstance(item, dict) and item.get("id") is not None:
                    indice_por_id[str(item["id"])] = idx

            for item in recebidas:
                if not isinstance(item, dict):
                    continue
                item_id = item.get("id")
                if item_id is not None and str(item_id) in indice_por_id:
                    existentes[indice_por_id[str(item_id)]] = item
                else:
                    if item_id is not None:
                        indice_por_id[str(item_id)] = len(existentes)
                    existentes.append(item)

            guardado = gravar_marcas_sincronizadas(existentes)

        self._enviar_json(200, {
            "ok": True,
            "ultima_atualizacao": guardado["ultima_atualizacao"],
            "total": len(guardado["marcas"]),
            "recebidas": len(recebidas),
        })

class ServidorHTTPReutilizavel(HTTPServer):
    allow_reuse_address = True


def iniciar_servidor_http():
    os.chdir(DIR_WEB)
    servidor = ServidorHTTPReutilizavel(("0.0.0.0", PORTA), ManipuladorGPS)
    print(f"[*] Servidor local ativo em http://0.0.0.0:{PORTA}")
    servidor.serve_forever()

def tunnel_esta_vivo():
    return PROC_TUNNEL is not None and PROC_TUNNEL.poll() is None


def garantir_tunnel_ativo(aguardar_segundos=5):
    global URL_TUNNEL_ATUAL
    with LOCK_TUNNEL:
        vivo = tunnel_esta_vivo()
        if vivo and URL_TUNNEL_ATUAL:
            return URL_TUNNEL_ATUAL
        if not vivo:
            URL_TUNNEL_ATUAL = None
            t_tun = threading.Thread(target=iniciar_tunnel, daemon=True)
            t_tun.start()

    passos = int(max(1, aguardar_segundos * 4))
    for _ in range(passos):
        if tunnel_esta_vivo() and URL_TUNNEL_ATUAL:
            return URL_TUNNEL_ATUAL
        time.sleep(0.25)
    return URL_TUNNEL_ATUAL


def iniciar_tunnel():
    global PROC_TUNNEL, URL_TUNNEL_ATUAL
    caminho_cf = Path("/home/luis/.local/bin/cloudflared")
    if not caminho_cf.is_file():
        print("[ERRO] cloudflared não encontrado em ~/.local/bin/cloudflared")
        return None

    if LOG_TUNNEL.exists():
        LOG_TUNNEL.unlink()

    proc = subprocess.Popen(
        [str(caminho_cf), "tunnel", "--url", f"http://127.0.0.1:{PORTA}"],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1
    )
    PROC_TUNNEL = proc

    url_https = None
    padrao = re.compile(r"https://[-a-zA-Z0-9.]+\.trycloudflare\.com")

    with open(LOG_TUNNEL, "w") as f_log:
        for linha in proc.stdout:
            f_log.write(linha)
            f_log.flush()
            match = padrao.search(linha)
            if match and not url_https:
                url_https = match.group(0)
                URL_TUNNEL_ATUAL = url_https
                print(f"\n=======================================================")
                print(f"🚀 GPS NÁUTICO INDEPENDENTE PRONTO COM HTTPS SEGURO:")
                print(f"👉 {url_https}")
                print(f"=======================================================\n")
                
                # Gerar ficheiro de texto no Ambiente de Trabalho
                FICHEIRO_LINK.write_text(
                    f"GPS NÁUTICO INDEPENDENTE\n\n"
                    f"Abre este link no telemóvel:\n{url_https}\n\n"
                    f"Depois clica em 'Instalar Aplicação' ou 'Adicionar ao Ecrã Principal'.\n"
                    f"A partir daí fica 100% gravado no telemóvel e funciona no mar sem Wi-Fi e sem PC.\n",
                    encoding="utf-8"
                )

                # Gerar imagem do QR Code
                qr = qrcode.QRCode(box_size=10, border=2)
                qr.add_data(url_https)
                qr.make(fit=True)
                img = qr.make_image(fill_color="black", back_color="white")
                img.save(str(FICHEIRO_QR))
                img.save(str(DIR_WEB / "static" / "qrcode_publico.png"))
                print(f"[OK] QR Code gerado em: {FICHEIRO_QR}")
                print(f"[OK] Link guardado em: {FICHEIRO_LINK}")
                print("\n📱 CÓDIGO QR PARA APONTAR A CÂMARA DO TELEMÓVEL:")
                qr.print_ascii(invert=True)

    proc.wait()
    if PROC_TUNNEL is proc:
        URL_TUNNEL_ATUAL = None
    return proc

if __name__ == "__main__":
    t = threading.Thread(target=iniciar_servidor_http, daemon=True)
    t.start()
    time.sleep(1)
    iniciar_tunnel()
