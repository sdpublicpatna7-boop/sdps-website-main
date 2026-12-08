import { useEffect, useRef, useState, useCallback } from "react";
import api from "../../lib/api";
import { Toaster, toast } from "sonner";
import {
  MessageSquare, Smartphone, RefreshCw, LogOut, Paperclip, X,
  Send, FlaskConical, Megaphone, Loader2, CheckCircle2, AlertTriangle, StopCircle, ArrowRight,
  FileSpreadsheet, Eye, Users, ChevronDown, ChevronUp, FileText, Check
} from "lucide-react";

const MAX_MEDIA_MB = 16;

export default function WhatsAppMarketing() {
  const [status, setStatus] = useState({ connected: false, qr: null, user: null });
  const [statusLoading, setStatusLoading] = useState(true);

  const [message, setMessage] = useState("");
  const [attachment, setAttachment] = useState(null);
  const [attachmentPreview, setAttachmentPreview] = useState(null);

  const [numbers, setNumbers] = useState("");
  const [contactsFile, setContactsFile] = useState(null);
  const [fileStats, setFileStats] = useState(null);
  const [parsingFile, setParsingFile] = useState(false);
  const [phoneCol, setPhoneCol] = useState("");
  const [nameCol, setNameCol] = useState("");
  const [showPreview, setShowPreview] = useState(false);

  const [testNumber, setTestNumber] = useState("");
  const [testTried, setTestTried] = useState(false);
  const [testing, setTesting] = useState(false);

  const [launching, setLaunching] = useState(false);
  const [progress, setProgress] = useState(null);

  const pollRef = useRef(null);

  const fetchStatus = useCallback(async () => {
    try {
      const r = await api.get("/whatsapp/status");
      setStatus(r.data);
    } catch {
      setStatus({ connected: false, qr: null, user: null });
    } finally {
      setStatusLoading(false);
    }
  }, []);

  // Poll connection status while not connected (to refresh the QR), and slowly when connected.
  useEffect(() => {
    fetchStatus();
    const id = setInterval(fetchStatus, status.connected ? 15000 : 5000);
    return () => clearInterval(id);
  }, [fetchStatus, status.connected]);

  // Poll campaign progress while a campaign is running.
  useEffect(() => {
    if (progress?.running) {
      pollRef.current = setInterval(async () => {
        try {
          const r = await api.get("/whatsapp/bulk-progress");
          setProgress(r.data);
          if (!r.data.running) clearInterval(pollRef.current);
        } catch { /* ignore transient */ }
      }, 2000);
      return () => clearInterval(pollRef.current);
    }
  }, [progress?.running]);

  const onPickAttachment = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const isMedia = f.type.startsWith("image/") || f.type.startsWith("video/");
    if (!isMedia) { toast.error("Attachment must be an image or video"); return; }
    if (f.size > MAX_MEDIA_MB * 1024 * 1024) { toast.error(`Attachment must be ≤ ${MAX_MEDIA_MB}MB`); return; }
    setAttachment(f);
    setAttachmentPreview({ url: URL.createObjectURL(f), type: f.type, name: f.name });
  };

  const clearAttachment = () => {
    if (attachmentPreview?.url) URL.revokeObjectURL(attachmentPreview.url);
    setAttachment(null);
    setAttachmentPreview(null);
  };

  // Parse uploaded Excel (.xlsx, .xls) or CSV file
  const parseContactsFile = async (file, overridePhone = null, overrideName = null) => {
    if (!file) return;
    setParsingFile(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (overridePhone !== null && overridePhone !== undefined) {
        fd.append("phone_col", overridePhone);
      }
      if (overrideName !== null && overrideName !== undefined) {
        fd.append("name_col", overrideName);
      }
      const res = await api.post("/whatsapp/parse-contacts", fd, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      setFileStats(res.data);
      if (overridePhone === null) {
        setPhoneCol(res.data.detected_phone_col || "");
      }
      if (overrideName === null) {
        setNameCol(res.data.detected_name_col || "");
      }
      toast.success(`Found ${res.data.unique_count} contacts in ${file.name}`);
    } catch (err) {
      toast.error(err?.response?.data?.detail || "Could not parse Excel / CSV file");
      setFileStats(null);
    } finally {
      setParsingFile(false);
    }
  };

  const onPickContactsFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setContactsFile(file);
    await parseContactsFile(file);
  };

  const handlePhoneColChange = (col) => {
    setPhoneCol(col);
    if (contactsFile) {
      parseContactsFile(contactsFile, col, nameCol);
    }
  };

  const handleNameColChange = (col) => {
    setNameCol(col);
    if (contactsFile) {
      parseContactsFile(contactsFile, phoneCol, col);
    }
  };

  const clearContactsFile = () => {
    setContactsFile(null);
    setFileStats(null);
    setPhoneCol("");
    setNameCol("");
    setShowPreview(false);
  };

  const countPastedNumbers = () => {
    return numbers.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean).length;
  };

  const totalRecipientsCount = () => {
    return countPastedNumbers() + (fileStats?.unique_count || 0);
  };

  const sendTest = async () => {
    if (!status.connected) { toast.error("WhatsApp is not connected"); return; }
    if (!testNumber.trim()) { toast.error("Enter a test number"); return; }
    if (!message.trim() && !attachment) { toast.error("Enter a message or attach media"); return; }
    setTesting(true);
    try {
      const fd = new FormData();
      fd.append("phone", testNumber.trim());
      // Preview replacement if test recipient name available
      const sampleName = fileStats?.preview?.[0]?.name || "Sample Recipient";
      fd.append("message", message.replace(/\{name\}/g, sampleName));
      if (attachment) fd.append("attachment", attachment);
      await api.post("/whatsapp/send-test", fd, { headers: { "Content-Type": "multipart/form-data" } });
      setTestTried(true);
      toast.success(`Test message sent to ${testNumber.trim()}. Verify it on WhatsApp before launching.`);
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Test send failed");
    } finally {
      setTesting(false);
    }
  };

  const launch = async () => {
    if (!status.connected) { toast.error("WhatsApp is not connected"); return; }
    if (!message.trim() && !attachment) { toast.error("Enter a message or attach media"); return; }
    if (!numbers.trim() && !contactsFile) { toast.error("Add recipient numbers or upload an Excel/CSV file"); return; }
    if (contactsFile && fileStats && fileStats.unique_count === 0) {
      toast.error("The uploaded spreadsheet has no valid phone numbers"); return;
    }
    if (!testTried && !window.confirm("You haven't sent a test message. Launch the campaign anyway?")) return;
    const totalCount = totalRecipientsCount();
    if (!window.confirm(`Launch the WhatsApp campaign to ${totalCount} recipient(s)? Messages are sent with a 2s delay between each to protect your account.`)) return;

    setLaunching(true);
    try {
      const fd = new FormData();
      fd.append("message", message);
      fd.append("numbers", numbers);
      if (contactsFile) {
        fd.append("contacts_file", contactsFile);
        if (phoneCol) fd.append("phone_col", phoneCol);
        if (nameCol) fd.append("name_col", nameCol);
      }
      if (attachment) fd.append("attachment", attachment);
      const r = await api.post("/whatsapp/send-bulk", fd, { headers: { "Content-Type": "multipart/form-data" } });
      toast.success(`Campaign started for ${r.data.contacts_count} recipients`);
      setProgress({ total: r.data.contacts_count, sent: 0, failed: 0, running: true, errors: [] });
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Failed to launch campaign");
    } finally {
      setLaunching(false);
    }
  };

  const stopCampaign = async () => {
    try {
      await api.post("/whatsapp/stop-bulk");
      toast.message("Stopping after the current message...");
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Stop failed");
    }
  };

  return (
    <div className="max-w-5xl">
      <Toaster position="top-right" richColors closeButton />

      <div className="flex items-center gap-3 mb-6">
        <div className="w-11 h-11 rounded-2xl bg-emerald-500/10 flex items-center justify-center">
          <MessageSquare className="w-6 h-6 text-emerald-600" />
        </div>
        <div>
          <h1 className="text-2xl font-headline font-semibold text-brand-blue">WhatsApp Marketing</h1>
          <p className="text-sm text-slate-500">Send personalized messages, posters, and reels to Excel spreadsheets or pasted numbers.</p>
        </div>
      </div>

      {/* Connection card */}
      <div className="bg-white rounded-2xl border border-black/5 p-5 mb-6 shadow-sm">
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div className="flex items-center gap-3">
            <Smartphone className="w-5 h-5 text-slate-500" />
            <div>
              <div className="text-sm font-semibold text-slate-700">Baileys WhatsApp Connection</div>
              {statusLoading ? (
                <div className="text-xs text-slate-400 flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> Checking…</div>
              ) : status.connected ? (
                <div className="text-xs text-emerald-600 font-medium flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Connected{status.user?.id ? ` · +${status.user.id.split(":")[0].replace("@s.whatsapp.net", "")}` : ""}
                </div>
              ) : (
                <div className="text-xs text-amber-600 font-medium flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" /> Not connected — scan QR or enter pairing code to link
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={fetchStatus} className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg border border-black/10 hover:bg-slate-50">
              <RefreshCw className="w-3.5 h-3.5" /> Refresh
            </button>
            <a href="/admin/integration-keys" className="flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-lg border border-black/10 hover:bg-slate-50">
              <LogOut className="w-3.5 h-3.5" /> Manage connection
            </a>
          </div>
        </div>

        {!status.connected && !statusLoading && (
          <div className="mt-4 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
            <span>WhatsApp is not linked yet. Open Pairing & QR page to link your school WhatsApp phone.</span>
            <a
              href="/admin/integration-keys"
              className="font-semibold bg-amber-600 hover:bg-amber-700 text-white px-3 py-1.5 rounded-lg transition-colors inline-flex items-center gap-1 shrink-0"
            >
              Open QR & Pairing <ArrowRight className="w-3.5 h-3.5" />
            </a>
          </div>
        )}
      </div>

      {/* Compose */}
      <div className="bg-white rounded-2xl border border-black/5 p-5 mb-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold text-slate-700">Message Template</div>
          <span className="text-xs text-slate-400 bg-slate-50 border border-slate-200 px-2.5 py-1 rounded-md font-mono">
            {"{name}"} = Recipient Name
          </span>
        </div>
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          rows={5}
          placeholder={"Type your announcement or campaign message…\n\nExample:\nDear {name},\nWe are pleased to inform you that your registration is confirmed!\nSD Public School"}
          className="w-full rounded-xl border border-black/10 p-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-blue/30 leading-relaxed font-sans"
        />

        <div>
          <div className="text-sm font-semibold text-slate-700 mb-2">Media Attachment (Optional — Poster / Image / Video Reel)</div>
          {attachmentPreview ? (
            <div className="relative inline-block">
              {attachmentPreview.type.startsWith("image/") ? (
                <img src={attachmentPreview.url} alt="preview" className="max-h-48 rounded-xl border border-black/10 shadow-sm" />
              ) : (
                <video src={attachmentPreview.url} controls className="max-h-48 rounded-xl border border-black/10 shadow-sm" />
              )}
              <button onClick={clearAttachment} className="absolute -top-2 -right-2 bg-red-500 hover:bg-red-600 text-white rounded-full p-1 shadow">
                <X className="w-3.5 h-3.5" />
              </button>
              <div className="text-[11px] text-slate-500 mt-1 truncate max-w-xs">{attachmentPreview.name}</div>
            </div>
          ) : (
            <label className="flex items-center gap-2 text-sm font-medium text-brand-blue cursor-pointer w-fit px-3.5 py-2.5 rounded-xl border border-dashed border-brand-blue/30 hover:bg-brand-blue/5 transition-colors">
              <Paperclip className="w-4 h-4" /> Add image or video (≤ 16MB)
              <input type="file" accept="image/*,video/*" className="hidden" onChange={onPickAttachment} />
            </label>
          )}
        </div>
      </div>

      {/* Test before launch */}
      <div className="bg-amber-50/80 rounded-2xl border border-amber-200 p-5 mb-6">
        <div className="flex items-center gap-2 mb-1.5">
          <FlaskConical className="w-5 h-5 text-amber-600" />
          <div className="text-sm font-semibold text-amber-900">Safety Step: Test First</div>
        </div>
        <p className="text-xs text-amber-700 mb-3">Send this exact template + attachment to one phone number to verify appearance and formatting before broadcasting to everyone.</p>
        <div className="flex flex-wrap gap-2 items-center">
          <input
            value={testNumber}
            onChange={(e) => setTestNumber(e.target.value)}
            placeholder="Test phone e.g. 9955190262"
            className="rounded-xl border border-amber-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-400 bg-white shadow-sm"
          />
          <button
            onClick={sendTest}
            disabled={testing || !status.connected}
            className="flex items-center gap-1.5 text-sm font-semibold px-4 py-2 rounded-xl bg-amber-500 text-white hover:bg-amber-600 disabled:opacity-50 shadow-sm transition-all"
          >
            {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Send Test Message
          </button>
          {testTried && <span className="text-xs text-emerald-700 font-medium flex items-center gap-1 bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 rounded-lg"><CheckCircle2 className="w-3.5 h-3.5" /> Test verified</span>}
        </div>
      </div>

      {/* Excel Spreadsheet Contacts & Recipients */}
      <div className="bg-white rounded-2xl border border-black/5 p-5 mb-6 shadow-sm space-y-5">
        <div>
          <h2 className="text-sm font-semibold text-slate-800 flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-600" />
            Recipients (Excel Spreadsheet or Pasted Numbers)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">Upload a student list, parent roster, or customer Excel sheet (.xlsx, .xls, .csv).</p>
        </div>

        {/* Spreadsheet Upload Box */}
        <div className="border border-slate-200 rounded-xl p-4 bg-slate-50/50">
          {!contactsFile ? (
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium text-slate-700 flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600" /> Upload Excel or CSV Sheet
                </div>
                <p className="text-xs text-slate-400 mt-0.5">Supports .xlsx, .xls, or .csv files with phone numbers & names.</p>
              </div>
              <label className="flex items-center gap-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 cursor-pointer px-4 py-2.5 rounded-xl shadow-sm transition-all shrink-0">
                <FileSpreadsheet className="w-4 h-4" /> Select Excel / CSV File
                <input
                  type="file"
                  accept=".xlsx, .xls, .csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/vnd.ms-excel"
                  className="hidden"
                  onChange={onPickContactsFile}
                />
              </label>
            </div>
          ) : (
            <div className="space-y-4">
              {/* File header */}
              <div className="flex items-center justify-between flex-wrap gap-2 pb-3 border-b border-slate-200">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center font-bold">
                    <FileSpreadsheet className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-800">{contactsFile.name}</div>
                    <div className="text-xs text-slate-400">{(contactsFile.size / 1024).toFixed(1)} KB</div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setShowPreview(!showPreview)}
                    className="text-xs font-semibold px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 flex items-center gap-1.5 text-slate-700"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    {showPreview ? "Hide Preview" : "Preview Contacts"}
                    {showPreview ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                  </button>
                  <button
                    onClick={clearContactsFile}
                    className="text-xs font-semibold px-2.5 py-1.5 rounded-lg text-rose-600 hover:bg-rose-50 transition-colors"
                  >
                    Remove File
                  </button>
                </div>
              </div>

              {parsingFile ? (
                <div className="py-6 flex items-center justify-center text-xs text-slate-500 gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-600" /> Reading and validating phone numbers from spreadsheet…
                </div>
              ) : fileStats ? (
                <>
                  {/* Stats Badges */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <div className="bg-white p-2.5 rounded-xl border border-slate-200">
                      <div className="text-[11px] text-slate-400 font-medium">Total Rows</div>
                      <div className="text-base font-bold text-slate-800">{fileStats.total_rows}</div>
                    </div>
                    <div className="bg-emerald-50/60 p-2.5 rounded-xl border border-emerald-200">
                      <div className="text-[11px] text-emerald-700 font-medium">Valid Unique Numbers</div>
                      <div className="text-base font-bold text-emerald-800">{fileStats.unique_count}</div>
                    </div>
                    <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                      <div className="text-[11px] text-slate-500 font-medium">Duplicates Filtered</div>
                      <div className="text-base font-bold text-slate-700">{fileStats.duplicate_count}</div>
                    </div>
                    <div className={`p-2.5 rounded-xl border ${fileStats.invalid_count > 0 ? "bg-rose-50/60 border-rose-200 text-rose-800" : "bg-slate-50 border-slate-200 text-slate-500"}`}>
                      <div className="text-[11px] font-medium">Invalid Numbers</div>
                      <div className="text-base font-bold">{fileStats.invalid_count}</div>
                    </div>
                  </div>

                  {/* Column mapping controls */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Phone Number Column:
                      </label>
                      <select
                        value={phoneCol}
                        onChange={(e) => handlePhoneColChange(e.target.value)}
                        className="w-full text-xs rounded-lg border border-slate-300 p-2 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 font-medium text-slate-700"
                      >
                        {fileStats.columns?.map((c) => (
                          <option key={c} value={c}>
                            {c} {c === fileStats.detected_phone_col ? "(Auto-detected)" : ""}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Name Column (for {"{name}"} personalization):
                      </label>
                      <select
                        value={nameCol}
                        onChange={(e) => handleNameColChange(e.target.value)}
                        className="w-full text-xs rounded-lg border border-slate-300 p-2 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20 font-medium text-slate-700"
                      >
                        <option value="">-- None (No personalization) --</option>
                        {fileStats.columns?.map((c) => (
                          <option key={c} value={c}>
                            {c} {c === fileStats.detected_name_col ? "(Auto-detected)" : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Preview Table */}
                  {showPreview && fileStats.preview?.length > 0 && (
                    <div className="mt-3 border border-slate-200 rounded-xl overflow-hidden bg-white">
                      <div className="px-3.5 py-2 bg-slate-100/70 border-b border-slate-200 text-xs font-semibold text-slate-700 flex items-center justify-between">
                        <span>Sample Contacts Preview (First {fileStats.preview.length})</span>
                        <span className="text-[11px] text-slate-500 font-normal">Phone numbers cleaned & formatted for WhatsApp</span>
                      </div>
                      <div className="overflow-x-auto max-h-56">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-2">Row</th>
                              <th className="px-3 py-2">Name</th>
                              <th className="px-3 py-2">Cleaned WhatsApp Phone</th>
                              <th className="px-3 py-2">Raw Excel Cell</th>
                              <th className="px-3 py-2">Message Preview</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {fileStats.preview.map((p, idx) => (
                              <tr key={idx} className={p.is_duplicate ? "bg-amber-50/40" : "hover:bg-slate-50/50"}>
                                <td className="px-3 py-2 font-mono text-slate-400">#{p.row}</td>
                                <td className="px-3 py-2 font-medium text-slate-800">{p.name || <span className="text-slate-400 italic">None</span>}</td>
                                <td className="px-3 py-2 font-mono text-emerald-700 font-semibold">{p.phone}</td>
                                <td className="px-3 py-2 font-mono text-slate-400 text-[11px]">{p.raw_phone}</td>
                                <td className="px-3 py-2 text-slate-600 truncate max-w-xs text-[11px]">
                                  {message ? message.replace(/\{name\}/g, p.name || "") : <span className="text-slate-400 italic">(Type message above)</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          )}
        </div>

        {/* Manual Pasted Numbers (Alternative / Supplementary) */}
        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">
            Or Paste Additional Numbers (Optional):
          </label>
          <textarea
            value={numbers}
            onChange={(e) => setNumbers(e.target.value)}
            rows={2}
            placeholder={"Enter numbers separated by comma, space or newline (e.g. 9955190262, 9876543210)"}
            className="w-full rounded-xl border border-black/10 p-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-brand-blue/30 font-mono text-slate-700"
          />
        </div>

        {/* Total Audience Counter */}
        <div className="flex items-center justify-between text-xs bg-slate-50 p-3 rounded-xl border border-slate-200">
          <span className="text-slate-600">
            Total Campaign Audience: <strong className="text-slate-900 font-semibold">{totalRecipientsCount()} recipient(s)</strong>
          </span>
          <span className="text-slate-400">
            {fileStats ? `${fileStats.unique_count} from spreadsheet` : "0 from spreadsheet"}
            {countPastedNumbers() > 0 ? ` + ${countPastedNumbers()} pasted` : ""}
          </span>
        </div>
      </div>

      {/* Launch + progress */}
      <div className="bg-white rounded-2xl border border-black/5 p-5 shadow-sm">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="text-xs text-slate-500 flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
            Messages are sent sequentially with a 2-second pacing delay to keep your WhatsApp account safe.
          </div>
          <div className="flex items-center gap-2">
            {progress?.running && (
              <button onClick={stopCampaign} className="flex items-center gap-1.5 text-sm font-semibold px-4 py-2 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 transition-colors">
                <StopCircle className="w-4 h-4" /> Stop Campaign
              </button>
            )}
            <button
              onClick={launch}
              disabled={launching || progress?.running || !status.connected || totalRecipientsCount() === 0}
              className="flex items-center gap-2 text-sm font-semibold px-5 py-2.5 rounded-xl bg-brand-blue text-white hover:opacity-90 disabled:opacity-50 shadow-sm transition-all"
            >
              {launching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Megaphone className="w-4 h-4" />}
              Launch WhatsApp Campaign ({totalRecipientsCount()})
            </button>
          </div>
        </div>

        {progress && (
          <div className="mt-5 pt-4 border-t border-slate-100">
            <div className="flex justify-between text-xs text-slate-500 mb-1.5 font-medium">
              <span>{progress.running ? "🚀 Broadcasting messages…" : "✅ Campaign Completed"}</span>
              <span>{progress.sent + progress.failed} of {progress.total} sent</span>
            </div>
            <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-500 transition-all duration-300"
                style={{ width: `${progress.total ? ((progress.sent + progress.failed) / progress.total) * 100 : 0}%` }}
              />
            </div>
            <div className="flex gap-4 mt-2.5 text-xs">
              <span className="text-emerald-700 font-semibold bg-emerald-50 px-2.5 py-1 rounded-md border border-emerald-200">
                ✓ Successfully Sent: {progress.sent}
              </span>
              <span className="text-rose-700 font-semibold bg-rose-50 px-2.5 py-1 rounded-md border border-rose-200">
                ✗ Failed: {progress.failed}
              </span>
            </div>
            {progress.errors?.length > 0 && (
              <details className="mt-3 bg-rose-50/50 rounded-xl p-3 border border-rose-200">
                <summary className="text-xs text-rose-700 font-semibold cursor-pointer">
                  View {progress.errors.length} failed delivery detail(s)
                </summary>
                <div className="text-[11px] font-mono text-rose-800 mt-2 max-h-36 overflow-y-auto space-y-1">
                  {progress.errors.map((e, i) => <div key={i} className="py-0.5">• {e}</div>)}
                </div>
              </details>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
