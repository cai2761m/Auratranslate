const paths = {
    swap: "M3 8h17l-4-4M21 16H4l4 4",
    copy: "M9 9h11v12H9zM6 16H4V3h11v3",
    check: "m4 12 5 5L20 6",
    cards: "M8 9h13v11H8zM5 17V6h13M2 14V3h13",
    text: "M4 8V5h16v3M12 5v14M8 19h8",
    retry: "M3 4v6h6M3 10a9 9 0 1 1 2.1 8",
    eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    hide: "M3 3l18 18M9 5.5A9 9 0 0 1 12 5c6.5 0 10 7 10 7a18 18 0 0 1-3 4M6 7c-2.5 2-4 5-4 5s3.5 7 10 7a10 10 0 0 0 5-1.3M10 10a3 3 0 0 0 4 4",
    model: "m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
    bookmark: "M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4Z",
    translate: "m4 5 12 0M10 3v2M7 5c0 5 3 8 7 10M13 5c0 5-3 8-8 11M14 20l4-10 4 10M15.5 17h5",
    services: "M5 4h14v6H5zM5 14h14v6H5zM8 7h.01M8 17h.01M15 7h1M15 17h1",
    subtitles: "M3 5h18v14H3zM6 13h5M14 13h4M6 16h3M12 16h6",
    webpage: "M3 4h18v16H3zM3 9h18M7 6.5h.01M10 6.5h.01M7 13h10M7 16h6",
    settings: "M4 7h9M17 7h3M4 17h3M11 17h9M13 4v6M7 14v6",
    globe: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18M12 3c-5 5-5 13 0 18 5-5 5-13 0-18",
    arrow: "M5 12h14m-5-5 5 5-5 5",
    chevron: "m8 10 4 4 4-4",
    plus: "M12 5v14M5 12h14",
    book: "M4 4h7c2 0 3 1 3 3v14c-1-1-2-2-4-2H4zM14 7c0-2 1-3 3-3h3v15h-3c-1 0-2 1-3 2",
    close: "m6 6 12 12M18 6 6 18",
    // Appearance: follow the system, pinned light, pinned dark.
    "theme-system": "M3 5h18v11H3zM8 20h8M12 16v4",
    "theme-light": "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
    "theme-dark": "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5",
};

export function Icon({name, className = ""}) {
    return (
        <svg
            className={`ui-icon ${className}`}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <path d={paths[name] || paths.translate}/>
        </svg>
    );
}
