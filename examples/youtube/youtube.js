"use strict";

const ytdl = require("ytdl-core");

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// handles youtube video pages and replaces them with a custom page that just streams the video
function processRequest(data) {
  const { hostname, pathname } = new URL(data.url);
  if (hostname === "www.youtube.com" && pathname === "/watch") {
    const res = data.clientResponse;
    // if we write headers, unblocker will detect that and stop trying to process this request
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });

    // todo: use config.prefix instead of hard-coding '/proxy/' into the url
    ytdl
      .getInfo(data.url)
      .then((info) => {
        // only use formats with combined audio and video (note these tend to be lower resolution)
        const formats = ytdl.filterFormats(info.formats, "audioandvideo");

        const thumbs = Array.isArray(info.videoDetails.thumbnails)
          ? info.videoDetails.thumbnails
          : [];
        const thumb = thumbs.length ? thumbs[thumbs.length - 1] : null;
        const safeTitle = escapeHtml(info.videoDetails.title);
        const safePoster =
          thumb && thumb.url ? ` poster="${escapeHtml(thumb.url)}"` : "";
        const safeDescription = escapeHtml(
          info.videoDetails.description || ""
        ).replace(/\n/g, "\n<br>");

        res.end(
          `<!DOCTYPE html>
<head>
<title>${safeTitle}</title>
<meta name="ROBOTS" content="NOINDEX, NOFOLLOW"/>
</head>
<body>
<h1>${safeTitle}</h1>
<video controls${safePoster} style="width: 100%">
${formats
  .map(
    (format) =>
      `  <source type="${escapeHtml(
        String(format.mimeType || "")
          .split(";")
          .shift()
      )}" src="/proxy/${escapeHtml(format.url)}">`
  )
  .join("\n")}
</video>
<p>${safeDescription}</p>
</body>
</html>
`
        );
      })
      .catch((err) => {
        console.error(`Error getting info for ${data.url}`, err);
        res.end("Error retrieving video info");
      });
  }
}

module.exports = {
  processRequest,
};
