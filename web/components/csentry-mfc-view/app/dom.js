/**
 * Small helpers for building the page.
 */

/**
 * Creates an element.
 *
 *     h('button', { class: 'btn', onclick: () => ..., dataset: { action: 'stop' } }, 'Stop')
 *
 * A property whose name starts with "on" is an event listener; "class", "style" (an object) and
 * "dataset" are what they say; anything else is set as an attribute (false and null leave it out).
 * Children are elements or text; text is never read as HTML.
 */
export function h(tag, properties, ...children) {
    const element = document.createElement(tag);

    for( const [name, value] of Object.entries(properties || { }) ) {
        if( value === null || value === undefined || value === false )
            continue;

        if( name === 'class' )
            element.className = value;

        else if( name === 'style' )
            Object.assign(element.style, value);

        else if( name === 'dataset' )
            Object.assign(element.dataset, value);

        else if( name.startsWith('on') && typeof value === 'function' )
            element.addEventListener(name.substring(2), value);

        else
            element.setAttribute(name, ( value === true ) ? '' : value);
    }

    append(element, children);

    return element;
}

export function append(element, children) {
    for( const child of children.flat(Infinity) ) {
        if( child === null || child === undefined || child === false )
            continue;

        element.append(( child instanceof Node ) ? child : document.createTextNode(String(child)));
    }

    return element;
}

export function clear(element) {
    element.replaceChildren();
    return element;
}

/** Gives the operator a file: the browser puts it with its downloads. */
export function download(content, name) {
    const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }));
    const link = h('a', { href: url, download: name, hidden: true });

    document.body.append(link);
    link.click();
    link.remove();

    // (the browser reads it after the click)
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** A Windows color (0x00BBGGRR), as the form files have them. */
export function colorRefToCss(colorRef) {
    const color = Number(colorRef) >>> 0;
    return `rgb(${color & 0xFF}, ${( color >> 8 ) & 0xFF}, ${( color >> 16 ) & 0xFF})`;
}

/** A color with transparency (0xAARRGGBB, possibly negative), as value sets have them. */
export function argbToCss(colorInt) {
    const color = Number(colorInt) >>> 0;
    const alpha = ( ( color >>> 24 ) & 0xFF ) / 255;

    return `rgba(${( color >> 16 ) & 0xFF}, ${( color >> 8 ) & 0xFF}, ${color & 0xFF}, ${alpha})`;
}

/**
 * The CSS of a Windows font: { height, bold, italic, underline, faceName }. A negative height is
 * the height of the characters, a positive one the height of the line.
 */
export function fontToStyle(font, fallbackSize = 13) {
    if( !font )
        return { };

    const height = Number(font.height) || 0;
    const size = ( height < 0 ) ? -height : ( height > 0 ) ? Math.round(height * 0.86) : fallbackSize;

    return {
        fontFamily: font.faceName ? `'${String(font.faceName).replace(/['\\]/g, '')}', sans-serif` : '',
        fontSize: `${size}px`,
        fontWeight: font.bold ? 'bold' : 'normal',
        fontStyle: font.italic ? 'italic' : 'normal',
        textDecoration: font.underline ? 'underline' : 'none'
    };
}

/** A size in bytes for people. */
export function formatSize(bytes) {
    if( bytes < 1024 )
        return `${bytes} bytes`;

    if( bytes < 1024 * 1024 )
        return `${( bytes / 1024 ).toFixed(bytes < 10240 ? 1 : 0)} KB`;

    return `${( bytes / 1048576 ).toFixed(1)} MB`;
}
