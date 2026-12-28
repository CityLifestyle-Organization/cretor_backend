const fs = require("fs");
const path = require("path");
const { UPLOAD_ROOT } = require("../config/uploadPaths");
const AppError = require("../utils/AppError");
const formatWhatsappPhoneNumber = require("../utils/formatWhatsappPhoneNumber");

// ================= CHATBOX WHATSAPP CONFIG =================
// Read lazily inside each call (not at module load) so a missing/misconfigured
// env var surfaces as a clear AppError at call time instead of a silent
// undefined baked in at require-time, and so tests can set process.env
// before invoking these functions.
const getChatboxConfig = () => {
  const baseUrl = process.env.CHATBOX_BASE_URL;
  const apiKey = process.env.CHATBOX_API_KEY;
  const phoneNumberId = process.env.CHATBOX_PHONE_NUMBER_ID;

  if (!baseUrl || !apiKey || !phoneNumberId) {
    // Never interpolate/log the actual key — only report which names are missing.
    throw new AppError(
      "WhatsApp (Chatbox) is not configured. Missing required environment variable(s).",
      500
    );
  }

  return { baseUrl, apiKey, phoneNumberId };
};

// ================= SEND CHATBOX REQUEST =================
// Shared low-level POST used by both message senders below. Mirrors the
// project's AppError-based error style (see qr.service.js / booking.service.js)
// instead of throwing raw fetch/HTTP errors.
const sendChatboxRequest = async (payload) => {
  const { baseUrl, apiKey, phoneNumberId } = getChatboxConfig();

  const url = `${baseUrl}/${phoneNumberId}/messages`;

  let response;

  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: apiKey,
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    // Network-level failure (DNS, timeout, connection refused, etc).
    // error.message from a fetch failure does not contain the apikey
    // (it was sent as a header value, never echoed back by the client),
    // so it is safe to surface as-is.
    throw new AppError(
      `Failed to reach Chatbox WhatsApp API: ${error.message}`,
      502
    );
  }

  let data;

  try {
    data = await response.json();
  } catch (error) {
    data = null;
  }

if (!response.ok) {
  console.error(
    "========== CHATBOX API ERROR =========="
  );

  console.error(
    "Status:",
    response.status
  );

  console.error(
    "Response:",
    JSON.stringify(data, null, 2)
  );

  console.error(
    "======================================"
  );

  let errorMessage;

  if (typeof data?.message === "string") {
    errorMessage = data.message;
  } else if (typeof data?.error === "string") {
    errorMessage = data.error;
  } else if (data?.error) {
    errorMessage = JSON.stringify(data.error);
  } else {
    errorMessage = JSON.stringify(data);
  }

  throw new AppError(
    errorMessage,
    response.status || 502
  );
}

  // HTTP success only means the request was accepted, not delivered. Logged so a
  // message that shows "sent" but never arrives can be traced in Chatbox.
  console.log("CHATBOX RESPONSE:", payload.to, payload.template?.name || payload.type, JSON.stringify(data));

  return data;
};

// With META_WHATSAPP_TOKEN in .env, upload straight to Meta. The message itself
// is still sent through Chatbox. Returns null so the caller can try Chatbox.
const uploadToMeta = async (buffer, type, phoneNumberId) => {
  const token = (process.env.META_WHATSAPP_TOKEN || "").trim();
  if (!token) return null;

  try {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("file", new Blob([buffer], { type }), type === "image/png" ? "card.png" : "card.jpg");

    const response = await fetch(`https://graph.facebook.com/v23.0/${phoneNumberId}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    const data = await response.json().catch(() => null);
    if (response.ok && data?.id) return data.id;

    console.error("META MEDIA ERROR:", response.status, JSON.stringify(data));
  } catch (error) {
    console.error("META MEDIA ERROR:", error.message);
  }
  return null;
};

// ================= UPLOAD MEDIA =================
// Uploads the image to Chatbox and returns its media id, so WhatsApp does not
// have to download it from our server. Chatbox wants the file in a field
// called "sheet" and answers { response: { id } }.
const uploadMedia = async (buffer, type = "image/jpeg") => {
  const { baseUrl, apiKey, phoneNumberId } = getChatboxConfig();

  const metaId = await uploadToMeta(buffer, type, phoneNumberId);
  if (metaId) return metaId;

  // Try the "sheet" field first, then Meta's standard "file" field.
  let reason = "";

  for (const field of ["sheet", "file"]) {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append(field, new Blob([buffer], { type }), type === "image/png" ? "card.png" : "card.jpg");

    let response;
    try {
      response = await fetch(`${baseUrl}/${phoneNumberId}/media`, {
        method: "POST",
        headers: { apikey: apiKey },
        body: form,
      });
    } catch (error) {
      throw new AppError(`Failed to reach Chatbox WhatsApp API: ${error.message}`, 502);
    }

    const raw = await response.text().catch(() => "");
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      // not JSON (e.g. an HTML error page)
    }

    // Chatbox style { response: { id } } or Meta style { id }
    const mediaId = data?.response?.id || data?.id;
    if (response.ok && mediaId) return mediaId;

    console.error("CHATBOX MEDIA ERROR:", field, response.status, raw.slice(0, 1000));
    reason += `[${field}: HTTP ${response.status} ${raw.replace(/"statusCode":\d+,/, "").slice(0, 55)}] `;
  }

  throw new AppError(`Could not upload the image to Chatbox. ${reason}`, 502);
};

// An image saved on this server is read from disk and uploaded to Chatbox
// (WhatsApp could not download it from our link). Other links stay links.
const toImage = async (imageUrl) => {
  const link = String(imageUrl).trim();
  const match = link.match(/\/uploads\/([^?#]+)\.(png|jpe?g)(?:[?#]|$)/i);

  if (match) {
    const file = path.resolve(UPLOAD_ROOT, `${match[1]}.${match[2]}`);
    if (file.startsWith(path.resolve(UPLOAD_ROOT) + path.sep) && fs.existsSync(file)) {
      const type = match[2].toLowerCase() === "png" ? "image/png" : "image/jpeg";
      try {
        return { id: await uploadMedia(fs.readFileSync(file), type) };
      } catch (error) {
        // Upload is down: let WhatsApp download the image from our link.
        console.error("CHATBOX UPLOAD FAILED, sending by link:", error.message);
      }
    }
  }

  return { link };
};

// ================= SEND IMAGE MESSAGE =================
// phone: recipient WhatsApp number (e.g. Booking.mobileNumber)
// imageUrl: publicly reachable image URL (e.g. BookingTicket.qrImage from Cloudinary)
// caption: optional text shown with the image
const sendImageMessage = async ({ phone, imageUrl, caption }) => {
  if (!phone || !String(phone).trim()) {
    throw new AppError("WhatsApp image message requires a recipient phone number.", 400);
  }

  if (!imageUrl || !String(imageUrl).trim()) {
    throw new AppError("WhatsApp image message requires an imageUrl.", 400);
  }

  const payload = {
    messaging_product: "whatsapp",
    preview_url: false,
    recipient_type: "individual",
    to: formatWhatsappPhoneNumber(phone),
    type: "image",
    image: {
      link: String(imageUrl).trim(),
      ...(caption ? { caption: String(caption) } : {}),
    },
  };

  return sendChatboxRequest(payload);
};

// ================= SEND MEDIA TEMPLATE MESSAGE =================
// Used to deliver an image (e.g. a booking's QR code) together with an
// approved WhatsApp template. Required whenever the customer-service
// 24-hour session window is closed — WhatsApp rejects a free-form
// sendImageMessage in that case with error 131047 ("Re-engagement
// message"). This is why services/booking.service.js's
// sendBookingWhatsAppNotifications and services/bookingTicket.service.js's
// resendTicket both use this function instead of sendImageMessage for
// the booking QR notification. Payload shape matches the Chatbox
// "Send Media Template Message" API exactly (see
// CHATBOX_PARTNERS_API_DOCUMENTATION, section 9): a template with a
// "header" component carrying the image, and a "body" component
// carrying the {{1}}, {{2}}, ... text parameters.
//
// phone: recipient WhatsApp number (e.g. Booking.mobileNumber)
// templateName: the exact, already-approved template name
//   (e.g. process.env.CHATBOX_QR_TEMPLATE_NAME)
// languageCode: the template's approved language code
//   (e.g. process.env.CHATBOX_QR_TEMPLATE_LANGUAGE)
// imageUrl: publicly reachable image URL used as the template's header
//   (e.g. BookingTicket.qrImage from Cloudinary)
// bodyParams: ordered array of strings filling the template's {{1}},
//   {{2}}, ... body placeholders, in order — see
//   utils/buildQrNotificationBodyParams.js for this project's exact
//   mapping for the "event_booking_qr_pass" template.
const sendMediaTemplateMessage = async ({
  phone,
  templateName,
  languageCode,
  imageUrl,
  imageBuffer, // JPG bytes: uploaded to Chatbox and sent by id instead of a link
  bodyParams = [],
}) => {
  if (!phone || !String(phone).trim()) {
    throw new AppError("WhatsApp template message requires a recipient phone number.", 400);
  }

  if (!templateName || !String(templateName).trim()) {
    throw new AppError("WhatsApp template message requires a templateName.", 400);
  }

  if (!languageCode || !String(languageCode).trim()) {
    throw new AppError("WhatsApp template message requires a languageCode.", 400);
  }

  if (!imageBuffer && (!imageUrl || !String(imageUrl).trim())) {
    throw new AppError("WhatsApp template message requires an imageUrl for the header.", 400);
  }

  const image = imageBuffer
    ? { id: await uploadMedia(imageBuffer) }
    : await toImage(imageUrl);

  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: formatWhatsappPhoneNumber(phone),
    type: "template",
    template: {
      name: String(templateName).trim(),
      language: {
        code: String(languageCode).trim(),
      },
      components: [
        {
          type: "header",
          parameters: [
            {
              type: "image",
              image,
            },
          ],
        },
        {
          type: "body",
          parameters: bodyParams.map((value) => ({
            type: "text",
            text: String(value ?? ""),
          })),
        },
      ],
    },
  };

  return sendChatboxRequest(payload);
};

// ================= SEND TEMPLATE MESSAGE (BODY ONLY) =================
// Used for approved WhatsApp templates that have NO header/media
// component -- e.g. the public-registration-link template
// ("event_registration_link", see
// utils/buildRegistrationBodyParams.js for its exact {{1}}-{{4}}
// mapping). Kept entirely separate from sendMediaTemplateMessage above
// (which always attaches an image header for the QR template) so the
// existing QR WhatsApp flow can never be affected by changes made here.
//
// phone: recipient WhatsApp number (e.g. Booking.mobileNumber)
// templateName: the exact, already-approved template name
//   (e.g. process.env.CHATBOX_REGISTRATION_TEMPLATE_NAME)
// languageCode: the template's approved language code
//   (e.g. process.env.CHATBOX_REGISTRATION_TEMPLATE_LANGUAGE)
// bodyParams: ordered array of strings filling the template's {{1}},
//   {{2}}, ... body placeholders, in order
// buttonParam: optional string value for the template's single Dynamic
//   URL "Visit Website" button (button index 0). When provided, a
//   `button` component (sub_type "url") is appended after the `body`
//   component, matching the Cloud-API component ordering/shape already
//   used above for the header/body components. Omitted entirely when
//   not provided, so templates with no button are unaffected.
const sendTemplateMessage = async ({
  phone,
  templateName,
  languageCode,
  bodyParams = [],
  buttonParam,
  // Extra: several dynamic-URL buttons, e.g. [{ index: 0, param: "abc" },
  // { index: 1, param: "abc" }] (used by the attendance reminder template
  // that has a Yes and a No button). Ignored when empty, so every
  // existing caller (which only uses buttonParam) behaves exactly as before.
  buttonParams = [],
}) => {
  if (!phone || !String(phone).trim()) {
    throw new AppError("WhatsApp template message requires a recipient phone number.", 400);
  }

  if (!templateName || !String(templateName).trim()) {
    throw new AppError("WhatsApp template message requires a templateName.", 400);
  }

  if (!languageCode || !String(languageCode).trim()) {
    throw new AppError("WhatsApp template message requires a languageCode.", 400);
  }

  const components = [
    {
      type: "body",
      parameters: bodyParams.map((value) => ({
        type: "text",
        text: String(value ?? ""),
      })),
    },
  ];

  if (buttonParam !== undefined && buttonParam !== null && String(buttonParam).trim() !== "") {
    components.push({
      type: "button",
      sub_type: "url",
      index: "0",
      parameters: [
        {
          type: "text",
          text: String(buttonParam).trim(),
        },
      ],
    });
  }

  (Array.isArray(buttonParams) ? buttonParams : []).forEach((button) => {
    if (
      !button ||
      button.param === undefined ||
      button.param === null ||
      String(button.param).trim() === ""
    ) {
      return;
    }

    components.push({
      type: "button",
      sub_type: "url",
      index: String(button.index ?? 0),
      parameters: [{ type: "text", text: String(button.param).trim() }],
    });
  });

  const payload = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: formatWhatsappPhoneNumber(phone),
    type: "template",
    template: {
      name: String(templateName).trim(),
      language: {
        code: String(languageCode).trim(),
      },
      components,
    },
  };

  return sendChatboxRequest(payload);
};

// ================= SEND TEXT MESSAGE =================
// phone: recipient WhatsApp number
// message: plain text body
const sendTextMessage = async ({ phone, message }) => {
  if (!phone || !String(phone).trim()) {
    throw new AppError("WhatsApp text message requires a recipient phone number.", 400);
  }

  if (!message || !String(message).trim()) {
    throw new AppError("WhatsApp text message requires a message body.", 400);
  }

  const payload = {
    messaging_product: "whatsapp",
    preview_url: false,
    recipient_type: "individual",
    to: formatWhatsappPhoneNumber(phone),
    type: "text",
    text: {
      body: String(message),
    },
  };

  return sendChatboxRequest(payload);
};

module.exports = {
  sendImageMessage,
  sendMediaTemplateMessage,
  sendTemplateMessage,
  sendTextMessage,
};