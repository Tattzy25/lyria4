/* Lyria 4 Playground — "Get code" snippets.
 * Classic script. Exposes window.L4.code.
 *
 * The snippets mirror the request this page sends: generateContent with audio and text responses, and for an
 * edit, the previous song passed back unchanged so its signature travels with it.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});

  function pyString(text) {
    const s = String(text);
    if (!s.includes('\n')) return JSON.stringify(s);
    return '"""' + s.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"') + '"""';
  }
  function jsString(text) {
    const s = String(text);
    if (!s.includes('\n')) return JSON.stringify(s);
    return '`' + s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${') + '`';
  }
  function ext(mime) { return mime === 'audio/mpeg' ? 'mp3' : 'wav'; }

  function python(o) {
    const lines = ['from google import genai', 'from google.genai import types', '', 'client = genai.Client()  # Reads GEMINI_API_KEY', ''];
    const wav = o.format === 'wav';
    const config = wav
      ? '{\n        "response_modalities": ["AUDIO", "TEXT"],\n        "response_format": {"audio": {"mime_type": "AUDIO_WAV"}},\n    }'
      : 'types.GenerateContentConfig(response_modalities=["AUDIO", "TEXT"])';
    if (o.previous) {
      lines.push('# The song you are editing. Keep the response from the call that made it.');
      lines.push('previous_prompt = ' + pyString(o.previous.userText));
      lines.push('previous = ...  # GenerateContentResponse from that call');
      lines.push('');
    }
    if (o.reference) {
      lines.push('with open("reference.' + ext(o.reference.mime) + '", "rb") as f:');
      lines.push('    reference = types.Part.from_bytes(data=f.read(), mime_type="' + o.reference.mime + '")');
      lines.push('');
    }
    const fallbackPrompt = o.previous ? 'Describe how to edit this song' : 'Describe the song you want';
    const prompt = pyString(o.prompt || fallbackPrompt);
    lines.push('response = client.models.generate_content(');
    lines.push('    model="' + o.model + '",');
    if (o.previous) {
      lines.push('    contents=[');
      lines.push('        types.Content(role="user", parts=[types.Part(text=previous_prompt)]),');
      lines.push('        # Pass the song back unchanged so its signature goes with it.');
      lines.push('        previous.candidates[0].content,');
      lines.push('        types.Content(role="user", parts=[' + (o.reference ? 'reference, ' : '') + 'types.Part(text=' + prompt + ')]),');
      lines.push('    ],');
    } else if (o.reference) {
      lines.push('    contents=[reference, ' + prompt + '],');
    } else {
      lines.push('    contents=' + prompt + ',');
    }
    lines.push('    config=' + config + ',');
    lines.push(')');
    lines.push('');
    lines.push('for part in response.candidates[0].content.parts:');
    lines.push('    if part.text:');
    lines.push('        print(part.text)  # Song plan and lyrics');
    lines.push('    elif part.inline_data:');
    lines.push('        with open("song.' + (wav ? 'wav' : 'mp3') + '", "wb") as f:');
    lines.push('            f.write(part.inline_data.data)');
    return lines.join('\n');
  }

  function javascript(o) {
    const lines = ['import { GoogleGenAI } from "@google/genai";', 'import * as fs from "node:fs";', '', 'const ai = new GoogleGenAI({}); // Reads GEMINI_API_KEY', ''];
    if (o.previous) {
      lines.push('// The song you are editing. Keep the response from the call that made it.');
      lines.push('const previousPrompt = ' + jsString(o.previous.userText) + ';');
      lines.push('const previous = /* response from that call */ undefined;');
      lines.push('');
    }
    if (o.reference) {
      lines.push('const reference = {');
      lines.push('  inlineData: {');
      lines.push('    mimeType: "' + o.reference.mime + '",');
      lines.push('    data: fs.readFileSync("reference.' + ext(o.reference.mime) + '").toString("base64"),');
      lines.push('  },');
      lines.push('};');
      lines.push('');
    }
    const fallbackPrompt = o.previous ? 'Describe how to edit this song' : 'Describe the song you want';
    const prompt = jsString(o.prompt || fallbackPrompt);
    lines.push('const response = await ai.models.generateContent({');
    lines.push('  model: "' + o.model + '",');
    if (o.previous) {
      lines.push('  contents: [');
      lines.push('    { role: "user", parts: [{ text: previousPrompt }] },');
      lines.push('    // Pass the song back unchanged so its signature goes with it.');
      lines.push('    previous.candidates[0].content,');
      lines.push('    { role: "user", parts: [' + (o.reference ? 'reference, ' : '') + '{ text: ' + prompt + ' }] },');
      lines.push('  ],');
    } else if (o.reference) {
      lines.push('  contents: [reference, { text: ' + prompt + ' }],');
    } else {
      lines.push('  contents: ' + prompt + ',');
    }
    if (o.format === 'wav') {
      lines.push('  config: {');
      lines.push('    responseModalities: ["AUDIO", "TEXT"],');
      lines.push('    responseFormat: { audio: { mimeType: "AUDIO_WAV" } },');
      lines.push('  },');
    } else {
      lines.push('  config: { responseModalities: ["AUDIO", "TEXT"] },');
    }
    lines.push('});');
    lines.push('');
    lines.push('for (const part of response.candidates[0].content.parts) {');
    lines.push('  if (part.text) {');
    lines.push('    console.log(part.text); // Song plan and lyrics');
    lines.push('  } else if (part.inlineData) {');
    lines.push('    fs.writeFileSync("song.' + (o.format === 'wav' ? 'wav' : 'mp3') + '", Buffer.from(part.inlineData.data, "base64"));');
    lines.push('  }');
    lines.push('}');
    return lines.join('\n');
  }

  function rest(o) {
    const userParts = [];
    if (o.reference) userParts.push({ inlineData: { mimeType: o.reference.mime, data: '<BASE64_REFERENCE_AUDIO>' } });
    userParts.push({ text: o.prompt || (o.previous ? 'Describe how to edit this song' : 'Describe the song you want') });
    const contents = [];
    if (o.previous) {
      contents.push({ role: 'user', parts: [{ text: o.previous.userText }] });
      contents.push({ role: 'model', parts: [
        { text: '<SONG_PLAN_FROM_PREVIOUS_RESPONSE>' },
        { inlineData: { mimeType: 'audio/mpeg', data: '<BASE64_AUDIO_FROM_PREVIOUS_RESPONSE>' }, thoughtSignature: '<SIGNATURE_FROM_PREVIOUS_RESPONSE>' },
      ] });
    }
    contents.push({ role: 'user', parts: userParts });
    const generationConfig = { responseModalities: ['AUDIO', 'TEXT'] };
    if (o.format === 'wav') generationConfig.responseFormat = { audio: { mimeType: 'AUDIO_WAV' } };
    const body = JSON.stringify({ contents, generationConfig }, null, 2).replace(/'/g, "'\\''");
    return [
      'curl "' + L4.api.DEFAULT_BASE_URL + '/models/' + o.model + ':generateContent" \\',
      '  -H "x-goog-api-key: $GEMINI_API_KEY" \\',
      '  -H "Content-Type: application/json" \\',
      "  -d '" + body + "'",
    ].join('\n');
  }

  const LANGS = [
    { id: 'python', label: 'Python', build: python },
    { id: 'javascript', label: 'JavaScript', build: javascript },
    { id: 'rest', label: 'REST', build: rest },
  ];

  L4.code = { LANGS };
})();
