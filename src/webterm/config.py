"""Settings in ~/.webterm (or $WEBTERM_HOME)."""
import hashlib, hmac, ipaddress, json, os, re, secrets, socket, sys
from pathlib import Path
from urllib.parse import urlsplit

HOME = Path(os.environ.get("WEBTERM_HOME") or Path.home() / ".webterm")
CONFIG = HOME / "config.json"
IMAGES = HOME / "images"            # pasted and dropped pictures
SESSIONS = HOME / "sessions.json"   # for restoring after a reboot
NOTES = HOME / "notes.txt"
VOICE_KEY = HOME / "gemini-key"     # for voice typing
LOG = HOME / "webterm.log"
MAC = sys.platform == "darwin"
TERMUX = "com.termux" in os.environ.get("PREFIX", "")
MIN_PASSWORD = 12


class ConfigError(Exception):
    pass


def load():
    try:
        return json.loads(CONFIG.read_text())
    except FileNotFoundError:
        return {"host": "localhost", "port": 7443, "scheme": "http", "password": ""}
    except (OSError, ValueError) as e:
        raise ConfigError(f"Can't read {CONFIG}: {e}")


def private_write(path, text):
    """Write a file only this user can read, without ever leaving half of it."""
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)


def save(config):
    private_write(CONFIG, json.dumps(config, indent=2) + "\n")


def hash_password(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    return salt.hex() + ":" + hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1).hex()


def check_password(password, stored):
    if ":" not in stored:
        return False
    return hmac.compare_digest(hash_password(password, bytes.fromhex(stored.split(":")[0])), stored)


def listen_ip(name):
    """The IP to listen on. The page is a full shell without HTTPS, so other devices can only
    reach it when an IP was asked for in so many words: 0.0.0.0, or one address of this device."""
    try:
        return str(ipaddress.IPv4Address(name))
    except ValueError:
        pass
    if name == "localhost" or name.endswith(".localhost"):
        return "127.0.0.1"
    try:
        ips = {a[4][0] for a in socket.getaddrinfo(name, None, type=socket.SOCK_STREAM)}
    except (OSError, UnicodeError):
        raise ConfigError(f"Can't find the address {name}")
    if not all(ipaddress.ip_address(ip.split("%")[0]).is_loopback for ip in ips):
        raise ConfigError(f"{name} is not on this device. Use localhost, or an IP: 0.0.0.0 lets other devices connect.")
    return sorted(ips)[0]


def parse_address(text):
    name, _, port = text.strip().removeprefix("http://").rstrip("/").rpartition(":")
    if not port.isdigit() or not 1024 <= int(port) <= 65535 or not re.fullmatch(r"[A-Za-z0-9.-]+", name):
        raise ConfigError("Write the address as name:port, for example localhost:7443 (port 1024 to 65535)")
    listen_ip(name)
    return name.lower(), int(port)


def is_open(config):
    """Can other devices connect?"""
    return not ipaddress.ip_address(listen_ip(config["host"]).split("%")[0]).is_loopback


def needs_login(config):
    return config.get("login", True)


def own_name(host, config):
    """Without a password, is this Host header really ours? Any website can point a name of its own
    at this device and would then pass the Origin check, so only names it can't have are accepted."""
    try:
        parts = urlsplit("//" + (host or ""))
        name, port = parts.hostname or "", parts.port
    except ValueError:
        return False
    if name in ("localhost", config["host"]) or name.endswith(".localhost"):
        return True
    try:
        ipaddress.ip_address(name)
        return True
    except ValueError:
        # The name of an HTTPS proxy is not known here, but it does not come with our own port.
        return config["scheme"] == "https" and bool(name) and port != config["port"]


def url(config):
    """The address for a browser on this device."""
    return f"http://{'localhost' if config['host'] == '0.0.0.0' else config['host']}:{config['port']}"


def outside_url(config):
    """The address for other devices."""
    host = config["host"]
    if host == "0.0.0.0":
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            try:
                s.connect(("192.0.2.1", 9))      # sends nothing, only picks the network
                host = s.getsockname()[0]
            except OSError:
                host = "IP-OF-THIS-DEVICE"
    return f"http://{host}:{config['port']}"
