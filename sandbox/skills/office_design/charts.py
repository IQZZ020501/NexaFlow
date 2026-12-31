"""Optional raster exhibits. Prefer native Office charts for editable data."""

from math import pi

from .theme import CJK, palette


def plot(
    path,
    kind,
    labels,
    values,
    *,
    theme=None,
    secondary=None,
    units=("", ""),
    size=(6.0, 3.2),
):
    """Save a transparent 300 dpi PNG. Waterfall values are signed changes."""
    from matplotlib import font_manager, rc_context
    from matplotlib.figure import Figure
    from matplotlib.ticker import MaxNLocator

    if not labels or len(labels) != len(values):
        raise ValueError("Supply a label for each value.")
    theme = theme or palette()
    font = font_manager.FontProperties(family=CJK)
    font_manager.findfont(font, fallback_to_default=False)
    ink, muted, rule = ("#" + color for color in (theme.ink, theme.muted, theme.rule))
    primary, other, contrast, _ = ["#" + color for color in theme.series]
    with rc_context(
        {
            "font.family": [CJK],
            "font.size": 10,
            "text.color": ink,
            "axes.labelcolor": ink,
            "xtick.color": muted,
            "ytick.color": muted,
            "axes.spines.top": False,
            "axes.spines.right": False,
            "axes.spines.left": False,
            "axes.spines.bottom": False,
            "grid.color": rule,
            "axes.unicode_minus": False,
        }
    ):
        fig = Figure(figsize=size, layout="constrained")
        ax = fig.add_subplot(projection="polar" if kind == "radar" else None)
        xs = range(len(labels))
        if kind == "radar":
            if len(labels) < 3 or min(values) < 0:
                raise ValueError(
                    "Radar needs at least three non-negative measures on the same scale."
                )
            angles = [2 * pi * i / len(labels) for i in xs]
            ax.set_xticks(angles, labels)
            ax.set_ylim(bottom=0)
            ax.yaxis.set_major_locator(MaxNLocator(4))
            ax.spines["polar"].set_color(rule)
            ax.plot([*angles, angles[0]], [*values, values[0]], color=primary)
            ax.fill(angles, values, color=primary, alpha=0.14)
        elif kind == "ranking":
            order = sorted(xs, key=values.__getitem__)
            bars = ax.barh(
                xs,
                [values[i] for i in order],
                color=[other] * (len(labels) - 1) + [primary],
                height=0.58,
            )
            ax.set_yticks(xs, [labels[i] for i in order])
            ax.bar_label(bars, padding=4, color=ink)
            ax.margins(x=0.18)
            ax.xaxis.set_visible(False)
            ax.tick_params(length=0)
        elif kind == "waterfall":
            start = 0
            for i, change in enumerate(values):
                ax.bar(
                    i,
                    change,
                    bottom=start,
                    color=primary if change >= 0 else contrast,
                    width=0.65,
                )
                start += change
                if i < len(labels) - 1:
                    ax.plot(
                        [i + 0.325, i + 0.675],
                        [start, start],
                        color=muted,
                        linewidth=0.7,
                    )
            ax.axhline(0, color=rule)
            ax.set_xticks(xs, labels)
            ax.set_ylabel(units[0])
        elif kind == "dual":
            if secondary is None or len(secondary) != len(labels) or not all(units):
                raise ValueError("Label both axes and align the series.")
            ax.bar(xs, values, color=primary, width=0.55)
            ax.set_xticks(xs, labels)
            ax.set_ylabel(units[0], color=primary)
            right = ax.twinx()
            right.plot(xs, secondary, color=contrast, marker="o")
            right.set_ylabel(units[1], color=contrast)
        else:
            raise ValueError("Use ranking, waterfall, dual or radar.")
        fig.savefig(path, dpi=300, transparent=True, format="png")
