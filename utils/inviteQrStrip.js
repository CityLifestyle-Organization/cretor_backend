// utils/inviteQrStrip.js
//
// Adds the guest's UNIQUE QR in a white strip UNDER a finished invitation
// card. The card itself is never touched.
const sharp = require("sharp");
const QRCode = require("qrcode");
const cfg = require("../config/inviteQr");

const escapeMarkup = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// text -> trimmed PNG
const renderText = async (text, color, fontSize) => {
  const input = await sharp({
    text: {
      text: `<span foreground="${color}">${escapeMarkup(text)}</span>`,
      font: `${cfg.FONT_FAMILY} ${fontSize}`,
      fontfile: cfg.FONT_FILE,
      align: "center",
      rgba: true,
      dpi: 72,
    },
  })
    .png()
    .toBuffer();

  try {
    const { data, info } = await sharp(input)
      .trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 1 })
      .png()
      .toBuffer({ resolveWithObject: true });
    return { buffer: data, width: info.width, height: info.height };
  } catch {
    const meta = await sharp(input).metadata();
    return { buffer: input, width: meta.width, height: meta.height };
  }
};

const addQrStrip = async (cardBuffer, qrValue) => {
  const { width: W, height: H } = await sharp(cardBuffer).metadata();
  const q = cfg.QR;

  const qrSize = Math.max(120, Math.round((W * q.sizePct) / 100));
  const pad = Math.round(W * 0.04);
  const gap = Math.round(W * 0.02);

  const qrPng = await QRCode.toBuffer(String(qrValue), {
    type: "png",
    errorCorrectionLevel: "M",
    margin: 1, // white quiet zone so phones scan it instantly
    width: qrSize,
  });

  const label = await renderText(q.label, q.textColor, Math.max(10, Math.round(W * 0.034)));
  const idText = await renderText(`ID: ${qrValue}`, q.textColor, Math.max(10, Math.round(W * 0.03)));

  const qrTop = H + pad;
  const labelTop = qrTop + qrSize + gap;
  const idTop = labelTop + label.height + Math.round(gap / 2);
  const stripH = idTop + idText.height + pad - H;
  const center = (w) => Math.max(0, Math.round((W - w) / 2));

  return sharp({
    create: { width: W, height: H + stripH, channels: 3, background: q.background },
  })
    .composite([
      { input: cardBuffer, left: 0, top: 0 },
      { input: qrPng, left: center(qrSize), top: qrTop },
      { input: label.buffer, left: center(label.width), top: labelTop },
      { input: idText.buffer, left: center(idText.width), top: idTop },
    ])
    .png({ compressionLevel: 9 })
    .toBuffer();
};

// finished card (JPG buffer from inviteCard.service.generateCard) -> PNG for WhatsApp (< 5 MB)
const buildQrCardPng = async (cardJpg, qrValue) => {
  // Resize the card FIRST, then add the strip, so the QR keeps its real size (always scannable).
  const resized = await sharp(cardJpg)
    .resize({ width: cfg.SEND_WIDTH, withoutEnlargement: true })
    .png()
    .toBuffer();

  let png = await addQrStrip(resized, qrValue);
  if (png.length > 4 * 1024 * 1024) {
    png = await sharp(png).png({ palette: true, quality: 90, compressionLevel: 9 }).toBuffer();
  }
  return png;
};

module.exports = { addQrStrip, buildQrCardPng };
