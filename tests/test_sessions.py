from webterm.sessions import merge, same_boot


def session(name, claude=None):
    pane = {"cwd": "/"} | ({"claude": claude} if claude else {})
    return {"name": name, "windows": [{"name": "", "layout": "", "active": True, "panes": [pane]}]}


def test_closed_session_is_forgotten_after_two_saves():
    once = merge([session("a"), session("b")], [session("a")])
    assert [s["name"] for s in once] == ["a", "b"]
    assert [s["name"] for s in merge(once, [session("a")])] == ["a"]


def test_unknown_conversation_keeps_the_last_one():
    known = {"id": "abc", "cwd": "/", "flags": []}
    kept = merge([session("a", known)], [session("a", {"id": None, "cwd": None, "flags": []})])
    assert kept[0]["windows"][0]["panes"][0]["claude"] == known


def test_boot():
    assert same_boot("x", "x") and not same_boot("x", "y") and not same_boot(None, "x")
    assert same_boot("time:1000", "time:1010") and not same_boot("time:1000", "time:5000")
