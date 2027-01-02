"""The `webterm` command."""
import argparse, getpass, os, plistlib, shlex, shutil, subprocess, sys
from pathlib import Path

from . import __version__
from . import config as settings
from .config import LOG, MAC, TERMUX, ConfigError

LABEL = "webterm"
AGENT = Path.home() / "Library/LaunchAgents/io.github.mortytech.webterm.plist"
BOOT_SCRIPT = Path.home() / ".termux/boot/webterm"
COMMAND = [sys.executable, "-m", "webterm", "run"]


# The service must use the same settings folder as this command.
HOME_ENV = {"WEBTERM_HOME": str(settings.HOME.absolute())} if os.environ.get("WEBTERM_HOME") else {}


def install_hint(program):
    if TERMUX:
        return f"pkg install {program}"
    if MAC:
        return f"brew install {program}"
    for tool, command in (("apt-get", "sudo apt install"), ("dnf", "sudo dnf install"), ("pacman", "sudo pacman -S"), ("apk", "apk add")):
        if shutil.which(tool):
            return f"{command} {program}"
    return f"your package manager: {program}"


def ask_password():
    if not sys.stdin.isatty():
        password = sys.stdin.readline().rstrip("\n")
        if len(password) < settings.MIN_PASSWORD:
            raise ConfigError(f"The password needs at least {settings.MIN_PASSWORD} characters")
        return settings.hash_password(password)
    while True:
        password = getpass.getpass(f"Choose a password (at least {settings.MIN_PASSWORD} characters): ")
        if len(password) < settings.MIN_PASSWORD:
            print("Too short.")
        elif getpass.getpass("Again: ") != password:
            print("They are not the same.")
        else:
            return settings.hash_password(password)


def prepare(args):
    """Settings from the command line are remembered. Asks for a password the first time."""
    if not shutil.which("tmux"):
        raise ConfigError(f"tmux is missing. Install it with: {install_hint('tmux')}")
    config = settings.load()
    before = dict(config)
    if args.listen:
        config["host"], config["port"] = settings.parse_address(args.listen)
    if args.behind_https is not None:
        config["scheme"] = "https" if args.behind_https else "http"
    if args.password is not None:
        config["login"] = args.password
    settings.listen_ip(config["host"])
    if args.listen and settings.is_open(config) and not settings.needs_login(config) and args.password is None:
        raise ConfigError("WebTerm is set to ask for no password. Add --password, or --no-password if every device may use it.")
    if settings.needs_login(config) and not config["password"]:
        config["password"] = ask_password()
    if config != before:
        settings.save(config)
    return config


def open_browser(address):
    for tool in ("termux-open-url", "open", "xdg-open"):
        if shutil.which(tool):
            return subprocess.Popen([tool, address], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def tell_outside(config):
    if settings.is_open(config) and config["scheme"] == "http":
        print(f"Other devices can connect: {settings.outside_url(config)}   (not encrypted: only for networks you trust)", flush=True)


def tell_no_password(config):
    if settings.needs_login(config):
        return
    who = "Everyone who can reach this address" if settings.is_open(config) or config["scheme"] == "https" else "Every user and program on this device"
    print(f"No password: {who} can run commands as {getpass.getuser()}. Undo with --password", flush=True)


def run(args):
    import uvicorn
    from . import server, sessions
    config = prepare(args)
    # Before listening, so that open browser tabs find their sessions again.
    try:
        names = sessions.restore(server.TMUX, settings.SESSIONS)
        if names:
            print("Restored after reboot:", ", ".join(names), flush=True)
    except Exception as e:
        print("Restoring the sessions failed:", repr(e), flush=True)
    address = settings.url(config)
    print(f"WebTerm: {address}   (Ctrl+C stops it, your sessions keep running)", flush=True)
    tell_outside(config)
    tell_no_password(config)
    if args.open:
        open_browser(address)
    uvicorn.run(server.make_app(config), host=settings.listen_ip(config["host"]), port=config["port"],
                log_level="warning", access_log=False, server_header=False, proxy_headers=False,
                ws_ping_interval=25, ws_ping_timeout=25, ws_max_size=4 * 1024 * 1024, timeout_graceful_shutdown=2)


def password(args):
    config = settings.load()
    config["password"], config["login"] = ask_password(), True
    settings.save(config)
    print("Saved. Restart WebTerm to use it.")


def voice(args):
    key = (getpass.getpass("Gemini API key, from https://aistudio.google.com/apikey (empty turns voice typing off): ")
           if sys.stdin.isatty() else sys.stdin.readline()).strip()
    if key and not (key.isascii() and key.isprintable() and " " not in key):
        raise ConfigError("That is not a key")
    if key:
        settings.private_write(settings.VOICE_KEY, key)
    else:
        settings.VOICE_KEY.unlink(missing_ok=True)
    print(f"Voice typing is {'on' if key else 'off'}. Load the page again.")


def systemd():
    """(systemctl command, unit file)"""
    if os.getuid() == 0:
        return ["systemctl"], Path("/etc/systemd/system/webterm.service")
    return ["systemctl", "--user"], Path.home() / ".config/systemd/user/webterm.service"


def install(args):
    config = prepare(args)
    path = os.environ.get("PATH", os.defpath)
    if TERMUX:
        BOOT_SCRIPT.parent.mkdir(parents=True, exist_ok=True)
        command = shlex.join(["env", *(f"{k}={v}" for k, v in HOME_ENV.items()), *COMMAND])
        BOOT_SCRIPT.write_text(f"#!{os.environ['PREFIX']}/bin/sh\ntermux-wake-lock\nexec {command} >> {shlex.quote(str(LOG))} 2>&1\n")
        BOOT_SCRIPT.chmod(0o700)
        print("WebTerm will start when the phone starts, once you install the Termux:Boot app\n"
              "(from the same place as Termux) and open it one time. To start it now, run: webterm")
        return
    if MAC:
        AGENT.parent.mkdir(parents=True, exist_ok=True)
        AGENT.write_bytes(plistlib.dumps({
            "Label": AGENT.stem, "ProgramArguments": COMMAND, "RunAtLoad": True, "KeepAlive": True, "AbandonProcessGroup": True,
            "EnvironmentVariables": {"PATH": path, "LANG": "en_US.UTF-8", "SHELL": os.environ.get("SHELL", "/bin/zsh"), **HOME_ENV},
            "StandardOutPath": str(LOG), "StandardErrorPath": str(LOG)}))
        domain = f"gui/{os.getuid()}"
        subprocess.run(["launchctl", "bootout", f"{domain}/{AGENT.stem}"], capture_output=True)
        subprocess.run(["launchctl", "bootstrap", domain, str(AGENT)], check=True)
    elif shutil.which("systemctl"):
        ctl, unit = systemd()
        unit.parent.mkdir(parents=True, exist_ok=True)
        quote = lambda s: '"' + s.replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%") + '"'
        variables = {"PATH": path, "SHELL": os.environ.get("SHELL", "/bin/sh"), "HOME": str(Path.home()), "LANG": "C.UTF-8", **HOME_ENV}
        environment = " ".join(quote(f"{k}={v}") for k, v in variables.items())
        command = " ".join(quote(c) for c in COMMAND)
        unit.write_text(f"""[Unit]
Description=WebTerm (web terminal for tmux)
After=network.target

[Service]
ExecStart={command}
Environment={environment}
Restart=always
RestartSec=3
# Restarting WebTerm must never stop the tmux sessions.
KillMode=process

[Install]
WantedBy={"multi-user.target" if os.getuid() == 0 else "default.target"}
""")
        subprocess.run([*ctl, "daemon-reload"], check=True)
        subprocess.run([*ctl, "enable", "webterm"], check=True, capture_output=True)
        subprocess.run([*ctl, "restart", "webterm"], check=True)
        if os.getuid():
            print("To start it before you log in, also run: sudo loginctl enable-linger " + getpass.getuser())
    else:
        raise ConfigError("No service manager found. Start it yourself with: webterm")
    print(f"WebTerm runs now and starts by itself: {settings.url(config)}")
    tell_outside(config)
    tell_no_password(config)


def uninstall(args):
    if TERMUX:
        BOOT_SCRIPT.unlink(missing_ok=True)
    elif MAC:
        subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}/{AGENT.stem}"], capture_output=True)
        AGENT.unlink(missing_ok=True)
    elif shutil.which("systemctl"):
        ctl, unit = systemd()
        subprocess.run([*ctl, "disable", "--now", "webterm"], capture_output=True)
        unit.unlink(missing_ok=True)
        subprocess.run([*ctl, "daemon-reload"])
    print(f"WebTerm no longer starts by itself. Settings and images are still in {settings.HOME}")


def main():
    parser = argparse.ArgumentParser(prog="webterm", description="A web terminal for tmux with right-to-left text.")
    parser.add_argument("--version", action="version", version=__version__)
    options = argparse.ArgumentParser(add_help=False)
    options.add_argument("--listen", metavar="NAME:PORT", help="address on this device (remembered; default localhost:7443)")
    options.add_argument("--behind-https", action=argparse.BooleanOptionalAction, default=None,
                         help="the page is opened through an HTTPS proxy such as nginx or Caddy (remembered)")
    options.add_argument("--password", action=argparse.BooleanOptionalAction, default=None,
                         help="ask for the password, or let everyone in who can reach the page (remembered; default: ask)")
    # The options belong to run and install; show them in the main help too.
    parser.formatter_class = argparse.RawDescriptionHelpFormatter
    parser.epilog = "options for run and install:\n" + options.format_help().partition("options:\n")[2]
    commands = parser.add_subparsers(dest="command", metavar="command")
    p = commands.add_parser("run", parents=[options], help="start WebTerm (the default)")
    p.add_argument("--open", action="store_true", help="also open the browser")
    p.set_defaults(call=run)
    commands.add_parser("install", parents=[options], help="start it now and at every boot or login").set_defaults(call=install)
    commands.add_parser("uninstall", help="undo install").set_defaults(call=uninstall)
    commands.add_parser("password", help="change the password").set_defaults(call=password)
    commands.add_parser("voice", help="set the Gemini key for voice typing and for correcting a message").set_defaults(call=voice)
    argv = sys.argv[1:]
    if not argv or (argv[0].startswith("-") and argv[0] not in ("-h", "--help", "--version")):
        argv = ["run", *argv]
    args = parser.parse_args(argv)
    try:
        args.call(args)
    except ConfigError as e:
        sys.exit(str(e))
    except subprocess.CalledProcessError as e:
        sys.exit(f"This command failed: {shlex.join(e.cmd)}")
    except KeyboardInterrupt:
        print()
