"""Tells a PC that's out of memory from a design that doesn't work."""
SIGNS = ("not enough memory", "bad_alloc", "bad allocation", "outofmemory", "unable to allocate")


def short(exc):
    """Whether this error, or one behind it, came from a lack of memory."""
    while exc:
        if isinstance(exc, MemoryError) or any(sign in str(exc).lower() for sign in SIGNS):
            return True
        exc = exc.__cause__ or exc.__context__
    return False


def broken(doc):
    """The features of a file that don't rebuild, unless memory is what they lacked."""
    bad = [o for o in doc.Objects if "Invalid" in o.State]
    for o in bad:
        if short(Exception(o.getStatusString())):
            raise MemoryError(o.getStatusString())
    return bad
