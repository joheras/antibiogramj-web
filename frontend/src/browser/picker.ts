// Google Picker: the only way for an app with the scope drive.file to open a file it did not create (an
// experiment someone shared with the user). Choosing a file in the Picker grants AntibiogramJ access to that
// file only. The Picker script (apis.google.com) is loaded when the user clicks "Open shared experiment".
// It needs an API key (VITE_GOOGLE_API_KEY) and the Cloud project number (taken from the client ID).

import { CLIENT_ID } from "./googleAuth";

export const API_KEY: string = import.meta.env.VITE_GOOGLE_API_KEY ?? "";
/** The Cloud project number: the first part of the OAuth client ID ("678909272334-….apps.googleusercontent.com"). */
export const APP_ID: string = import.meta.env.VITE_GOOGLE_APP_ID || /^(\d+)-/.exec(CLIENT_ID)?.[1] || "";
export const pickerConfigured = !!(CLIENT_ID && API_KEY && APP_ID);

const GAPI_URL = "https://apis.google.com/js/api.js";

interface DocsView {
  setMimeTypes(m: string): DocsView; setIncludeFolders(b: boolean): DocsView; setOwnedByMe(b: boolean): DocsView;
  setMode(m: string): DocsView; setFileIds(ids: string): DocsView; setQuery(q: string): DocsView;
}
interface PickerBuilder {
  addView(v: DocsView): PickerBuilder; setOAuthToken(t: string): PickerBuilder; setDeveloperKey(k: string): PickerBuilder;
  setAppId(id: string): PickerBuilder; setCallback(cb: (d: PickerData) => void): PickerBuilder; setTitle(t: string): PickerBuilder;
  enableFeature(f: string): PickerBuilder; setOrigin(o: string): PickerBuilder; build(): { setVisible(v: boolean): void };
}
interface PickerData { action: string; docs?: { id: string; name: string; mimeType?: string }[] }
interface PickerNs {
  DocsView: new (viewId?: string) => DocsView; PickerBuilder: new () => PickerBuilder;
  ViewId: { DOCS: string }; DocsViewMode: { LIST: string }; Feature: { MULTISELECT_ENABLED: string };
  Action: { PICKED: string; CANCEL: string };
}
type GapiWindow = Window & { gapi?: { load(lib: string, o: { callback: () => void; onerror: () => void }): void }; google?: { picker?: PickerNs } };

let pickerPromise: Promise<PickerNs> | null = null;
function loadPicker(): Promise<PickerNs> {
  const w = window as GapiWindow;
  pickerPromise ??= new Promise<PickerNs>((resolve, reject) => {
    const ready = () => w.gapi!.load("picker", {
      callback: () => (w.google?.picker ? resolve(w.google.picker) : reject(new Error("The Google Picker did not load"))),
      onerror: () => reject(new Error("The Google Picker did not load")),
    });
    if (w.gapi) return ready();
    const s = document.createElement("script");
    s.src = GAPI_URL;
    s.async = true;
    s.onload = ready;
    s.onerror = () => reject(new Error("Cannot load the Google Picker. Check the connection (or an ad/tracker blocker) and try again."));
    document.head.appendChild(s);
  }).catch((e) => { pickerPromise = null; throw e; });
  return pickerPromise;
}

export interface PickedFile { id: string; name: string }

/**
 * Shows Google's file chooser with the AntibiogramJ files (.json, or .zip if large) shared with the user (and, in a second tab,
 * all of theirs). With ``fileIds`` (a link to a shared experiment) it shows only those files. Resolves with the
 * chosen files ([] when cancelled).
 */
export async function pickSharedFiles(token: string, fileIds: string[] = []): Promise<PickedFile[]> {
  if (!pickerConfigured) throw new Error("Opening shared experiments is not configured in this build of AntibiogramJ (Google Picker API key missing).");
  const picker = await loadPicker();
  return new Promise<PickedFile[]>((resolve) => {
    const view = (owned?: boolean) => {
      const v = new picker.DocsView(picker.ViewId.DOCS).setMimeTypes("application/json,application/zip").setIncludeFolders(false).setMode(picker.DocsViewMode.LIST);
      if (fileIds.length) v.setFileIds(fileIds.join(","));
      else if (owned === false) v.setOwnedByMe(false);
      return v;
    };
    let builder = new picker.PickerBuilder()
      .setTitle(fileIds.length ? "Open the experiment shared with you" : "Choose AntibiogramJ experiments (.antibiogramj.json or .zip)")
      .setOAuthToken(token).setDeveloperKey(API_KEY).setAppId(APP_ID).setOrigin(window.location.origin)
      .enableFeature(picker.Feature.MULTISELECT_ENABLED)
      .setCallback((d) => {
        if (d.action === picker.Action.PICKED) resolve((d.docs ?? []).map((x) => ({ id: x.id, name: x.name })));
        else if (d.action === picker.Action.CANCEL) resolve([]);
      });
    builder = fileIds.length ? builder.addView(view()) : builder.addView(view(false)).addView(view());
    builder.build().setVisible(true);
  });
}
