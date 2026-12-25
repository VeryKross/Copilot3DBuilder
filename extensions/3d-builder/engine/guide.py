"""The assembly guide: a PDF with a picture for every step. Uses the matplotlib that comes with FreeCAD."""
INK, SOFT, FAINT, ACCENT = "#1b1e22", "#5c636c", "#d9dde2", "#c2560c"
PAPER = {"letter": (215.9, 279.4), "a4": (210.0, 297.0)}     # mm
MARGIN, FOOT = 18, 12
# The first of these that's installed sets the look. The rest fill in letters it doesn't have.
FONTS = ["Segoe UI", "Helvetica Neue", "Arial", "Yu Gothic", "Microsoft YaHei", "Malgun Gothic",
         "Hiragino Sans", "PingFang SC", "Apple SD Gothic Neo", "DejaVu Sans"]


def write(out, paper, title, summary, needs, steps, finished, parts, done):
    """needs: [{name, count, note, color}]; steps: [{title, text, picture}]; finished, parts and done are pictures too."""
    import matplotlib
    with matplotlib.rc_context({"pdf.fonttype": 42, "pdf.compression": 9}):   # 42 keeps text searchable
        book = Book(PAPER[paper])
        book.cover(title, summary, needs, finished, parts)
        for n, step in enumerate(steps, 1):
            book.step(n, step)
        book.done(done)
        book.save(out, title)
    return {"pages": len(book.pages)}


class Book:
    """Places text and pictures in mm from the top left of each page."""

    def __init__(self, size):
        from matplotlib import font_manager
        from matplotlib.backends.backend_agg import RendererAgg
        have = {f.name for f in font_manager.fontManager.ttflist}
        self.fonts = [f for f in FONTS if f in have]
        self.font = font_manager.FontProperties
        self.ruler = RendererAgg(10, 10, 72)
        self.w, self.h = size
        self.wide = self.w - 2 * MARGIN
        self.pages = []
        self.new_page()

    def new_page(self):
        from matplotlib.figure import Figure
        self.page = Figure(figsize=(self.w / 25.4, self.h / 25.4))
        self.pages.append(self.page)
        self.y = MARGIN

    def spot(self, x, y):
        return x / 25.4, (self.h - y) / 25.4

    def lines(self, text, size, width, weight="normal"):
        """Break text to a width in mm. Languages without spaces break anywhere."""
        font = self.font(family=self.fonts, size=size, weight=weight)
        out = []
        for paragraph in (text or "").splitlines() or [""]:
            words, line = [], ""
            for ch in paragraph:
                if words and not (ch == " " or words[-1].endswith(" ") or "\u3000" <= ch <= "\uffef"):
                    words[-1] += ch
                elif words and ch == " ":
                    words[-1] += ch
                else:
                    words.append(ch)
            for word in words:
                wide = self.ruler.get_text_width_height_descent((line + word).rstrip(), font, False)[0] / 72 * 25.4
                if line and wide > width:
                    out.append(line.rstrip())
                    line = ""
                line += word
            out.append(line.rstrip())
        return [text_line for text_line in out if text_line]

    def text(self, x, y, lines, size, color=INK, weight="normal", align="left"):
        """Write lines down from a first baseline. Returns the baseline after the last one."""
        for line in [lines] if isinstance(lines, str) else lines:
            self.page.text(*self.spot(x, y), line, transform=self.page.dpi_scale_trans, family=self.fonts, size=size,
                           color=color, weight=weight, ha=align, va="baseline", parse_math=False)
            y += size * 0.3528 * 1.42
        return y

    def dot(self, x, y, r, color, edge="none"):
        from matplotlib.patches import Circle
        self.page.add_artist(Circle(self.spot(x, y), r / 25.4, transform=self.page.dpi_scale_trans, facecolor=color, edgecolor=edge, linewidth=0.6))

    def picture(self, path, x, y, width, height):
        """Fit a picture inside a box, centred."""
        import numpy as np
        from PIL import Image
        image = Image.open(path).convert("RGB")
        scale = min(width / image.width, height / image.height)
        w, h = image.width * scale, image.height * scale
        # Enough for a sharp print without a huge file.
        most = round(w / 25.4 * 230)
        if image.width > most:
            image = image.resize((most, round(most * image.height / image.width)), Image.LANCZOS)
        left, top = x + (width - w) / 2, y + (height - h) / 2
        ax = self.page.add_axes((left / self.w, 1 - (top + h) / self.h, w / self.w, h / self.h))
        ax.imshow(np.asarray(image), interpolation="none", aspect="auto")
        ax.axis("off")

    def cover(self, title, summary, needs, finished, parts):
        y = self.text(MARGIN, self.y + 4, "ASSEMBLY GUIDE", 9, ACCENT, "bold")
        y = self.text(MARGIN, y + 7, self.lines(title, 28, self.wide, "bold")[:3], 28, INK, "bold")
        y = self.text(MARGIN, y - 4, self.lines(summary, 12, self.wide)[:3], 12, SOFT)
        # One column beside the parts, or two narrower ones when there are many. Anything over goes on the next page.
        columns = 1 if len(needs) <= 8 else 2
        column = self.wide * (0.5 if columns == 1 else 0.34)
        listed = [self.need(item, column - 6) for item in needs]
        spread, rest = self.share(listed, columns, 88)
        below = max(62, 14 + max(sum(item["tall"] for item in c) for c in spread))
        room = self.h - FOOT - MARGIN - below - y
        self.picture(finished, MARGIN, y, self.wide, room)
        y += room + 10
        self.text(MARGIN, y, "What you need", 15, INK, "bold")
        left = MARGIN + column * columns + 4
        self.picture(parts, left, y - 4, self.w - MARGIN - left, below - 6)
        for i, items in enumerate(spread):
            self.needs(items, MARGIN + column * i, y + 9)
        self.new_page()
        while rest:
            self.text(MARGIN, self.y + 6.8, "What you need, continued", 15, INK, "bold")
            spread, rest = self.share(rest, 2, self.h - FOOT - 2 * MARGIN - 20)
            for i, items in enumerate(spread):
                self.needs(items, MARGIN + self.wide / 2 * i, self.y + 17)
            self.new_page()

    def need(self, item, width):
        """Work out the lines for one thing in the parts list."""
        count = item.get("count") or ""
        name = item["name"] + (f" × {count}" if count.isdigit() and count != "1" else "")
        note = ", ".join(n for n in ("" if count.isdigit() else count, item.get("note")) if n)
        names, notes = self.lines(name, 10.5, width)[:2], self.lines(note, 8, width)[:3]
        return {"names": names, "notes": notes, "color": item.get("color") or "white", "tall": 3.6 + 5.2 * len(names) + 4 * len(notes)}

    def share(self, items, columns, most):
        """Split a list over columns, as evenly as it goes. Returns the columns, and what didn't fit."""
        tall = min(most, sum(item["tall"] for item in items) / columns)
        while True:
            out, rest = [[] for _ in range(columns)], list(items)
            for column in out:
                while rest and sum(item["tall"] for item in column) + rest[0]["tall"] <= tall:
                    column.append(rest.pop(0))
            if not rest or tall >= most:
                return out, rest
            tall = min(most, tall + 2)

    def needs(self, items, x, y):
        for item in items:
            self.dot(x + 1.8, y - 1.3, 1.7, item["color"], SOFT)
            below = self.text(x + 6, y, item["names"], 10.5)
            self.text(x + 6, below - 1.2, item["notes"], 8, SOFT)
            y += item["tall"]

    def step(self, n, step):
        indent, picture = 15, 88
        title = self.lines(step["title"], 15, self.wide - indent, "bold")
        text = self.lines(step["text"], 10.5, self.wide - indent)
        words = 7 + len(title) * 7.5 + len(text) * 5.3 + 3
        room = self.h - FOOT - 6 - self.y - words - 9
        if room < 70:
            self.new_page()
        else:
            picture = min(picture, room)
        top = self.y
        self.dot(MARGIN + 5, top + 5, 5, ACCENT)
        self.text(MARGIN + 5, top + 6.9, str(n), 14, "white", "bold", "center")
        y = self.text(MARGIN + indent, top + 6.8, title, 15, INK, "bold")
        y = self.text(MARGIN + indent, y - 1, text, 10.5, SOFT)
        self.picture(step["picture"], MARGIN, y, self.wide, picture)
        self.y = y + picture + 9

    def done(self, picture):
        """Close with the finished model, if the last page has room for it."""
        room = self.h - FOOT - 8 - self.y
        if room > 75:
            self.text(MARGIN, self.y + 6.8, "All done", 15, INK, "bold")
            self.picture(picture, MARGIN, self.y + 12, self.wide, min(room - 14, 105))

    def save(self, out, title):
        from matplotlib.backends.backend_pdf import PdfPages
        with PdfPages(out, metadata={"Title": f"{title}: assembly guide", "Creator": "3D Builder"}) as pdf:
            for n, self.page in enumerate(self.pages, 1):
                self.text(MARGIN, self.h - FOOT, self.lines(title, 8, self.wide - 30)[0], 8, SOFT)
                self.text(self.w - MARGIN, self.h - FOOT, f"{n} of {len(self.pages)}", 8, SOFT, align="right")
                pdf.savefig(self.page)
