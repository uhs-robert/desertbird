// The two small inline icons of the sidebar. Each is built with DOM calls, never markup, and takes its color from the text (stroke).

const SVG_NS = "http://www.w3.org/2000/svg";

function icon(path_data: string): SVGElement {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", path_data);
    svg.append(path);
    return svg;
}

export const chevron_icon = (): SVGElement => icon("M6 3l5 5-5 5");
export const menu_icon = (): SVGElement => icon("M2 4h12M2 8h12M2 12h12");
