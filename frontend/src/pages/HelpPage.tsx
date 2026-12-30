import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { MODE } from "../api";
import HelpSearch from "../components/HelpSearch";
import CategoryBadge from "../components/CategoryBadge";
import { CITATION } from "../comparison";
import { startExample } from "../example";
import { QC_SOURCE, QC_TABLES } from "../qc";
import { isStandalone, promptInstall, usePersistentStorage, usePwa } from "../pwa";
import { useSession } from "../session";
import { Legend } from "./PlatePage";
// Screenshots of the example plate (src/assets/example-plate.jpg) at each step, taken from the browser build.
import step1 from "../assets/help/step1-organism.webp";
import step2 from "../assets/help/step2-preprocessing.webp";
import step3 from "../assets/help/step3-disks.webp";
import step4 from "../assets/help/step4-antibiotics.webp";
import step5 from "../assets/help/step5-zones.webp";
import plateView from "../assets/help/plate-view.webp";
import experimentView from "../assets/help/experiment-view.webp";
import compareView from "../assets/help/compare-groups.webp"; // invented data

/** Contents, in the order of the page. */
const GROUPS: [string, [string, string][]][] = [
  ["Start", [["about", "What AntibiogramJ does"], ["example", "Your first analysis"], ["photos", "Taking good photos"]]],
  ["Analyse", [["workflow", "Step by step"], ["results", "Results and export"], ["qc", "Quality control"]]],
  ["Interpret", [["standards", "Standards and categories"], ["custom-antibiotics", "Your own antibiotics"], ["expert", "Expert system"],
    ["phenotypes", "Resistance phenotypes"]]],
  ["Research", [["compare", "Replicates and groups"]]],
  ["Data and devices", [["data", "Where your data is"],
    ...(MODE === "browser" ? [["drive", "Google Drive and phone"], ["install", "Phones, tablets and offline"]] as [string, string][] : [])]],
  ["Problems", [["faq", "FAQ and troubleshooting"], ["cite", "How to cite"]]],
];
const TITLE = new Map(GROUPS.flatMap(([, items]) => items));

// Results of the example plate with EUCAST 16.1 (see the screenshots).
const EXAMPLE_RESULTS: [string, string, string, string, string][] = [
  ["Tetracycline 30", "TE 30", "6.0", "–", "Not available"],
  ["Cefotaxime 5", "CTX 5", "9.5", "S ≥ 20 / R < 17", "Resistant"],
  ["Amoxicillin-clavulanic acid 20-10", "AMC 20-10", "6.1", "S ≥ 19 / R < 19", "Resistant"],
  ["Cefoxitin 30 (screen only)", "FOX 30", "19.1", "S ≥ 19 / R < 19", "Susceptible"],
  ["Chloramphenicol 30", "C 30", "24.4", "–", "Not available"],
  ["Ceftazidime 10", "CAZ 10", "17.9", "S ≥ 22 / R < 19", "Resistant"],
  ["Ampicillin 10", "AMP 10", "6.2", "S ≥ 14 / R < 14", "Resistant"],
];

const NARROW = "(max-width: 900px)"; // as in styles.css

function Figure({ src, caption, width = 1000, height = 625 }: { src: string; caption: string; width?: number; height?: number }) {
  return (
    <figure className="figure">
      <a href={src} target="_blank" rel="noreferrer" title="Open full size">
        <img src={src} alt={caption} width={width} height={height} loading="lazy" />
      </a>
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

export default function HelpPage() {
  const { catalog } = useSession();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const [error, setError] = useState<string | null>(null);
  const defaultStandard = catalog.standards.find((s) => s.is_default) ?? catalog.standards[0];

  const body = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState("about");
  const [contents, setContents] = useState(() => !matchMedia(NARROW).matches); // on a phone, closed until it is needed

  /** Scrolls to a block, opening what hides it. ``mark``: it was found by the search, so show which one it is. */
  const show = (el: HTMLElement | null, mark = false) => {
    if (!el) return;
    for (let d = el.closest("details"); d; d = d.parentElement?.closest("details") ?? null) d.open = true;
    el.scrollIntoView({ block: mark && !el.matches("h2, h3, summary") ? "center" : "start" });
    if (!mark) return;
    el.classList.add("help-found");
    setTimeout(() => el.classList.remove("help-found"), 2500);
  };

  // Scroll to the section in the URL (#/help#photos in the browser build, /help#photos in the server build).
  useEffect(() => {
    if (hash) show(document.getElementById(hash.slice(1)));
    else window.scrollTo(0, 0);
  }, [hash]);

  // The section being read, marked in the contents.
  useEffect(() => {
    const update = () => {
      const all = [...body.current!.querySelectorAll<HTMLElement>(":scope > section")];
      const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 2; // the last ones never reach the top
      setCurrent((atEnd ? all[all.length - 1] : all.filter((x) => x.getBoundingClientRect().top < 140).pop() ?? all[0]).id);
    };
    addEventListener("scroll", update, { passive: true });
    return () => removeEventListener("scroll", update);
  }, []);

  const tryExample = () => startExample(catalog).then(navigate).catch((e) => setError((e as Error).message));
  // Links inside the page: a plain href="#id" would change the route of the HashRouter.
  const go = (id: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    navigate({ hash: id }, { replace: true });
    show(document.getElementById(id));
    if (matchMedia(NARROW).matches) setContents(false);
  };
  const link = (id: string, text: string) => <a href={`#${id}`} onClick={go(id)}>{text}</a>;

  return (
    <div className="page">
      <nav className="crumbs"><Link to="/">Experiments</Link> / Help</nav>
      <div className="page-head">
        <h1>How to use AntibiogramJ</h1>
        <div className="actions">
          <button className="primary" onClick={tryExample}>Try it with an example plate</button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}

      <HelpSearch root={body} onGo={(el) => show(el, true)} />

      <div className="help-page">
        <details className="help-toc" open={contents} onToggle={(e) => setContents(e.currentTarget.open)}>
          <summary>Contents<span className="muted"> · {TITLE.get(current)}</span></summary>
          <nav aria-label="Help contents">
            {GROUPS.map(([group, items]) => (
              <div key={group}>
                <b>{group}</b>
                {items.map(([id, title]) => <a key={id} href={`#${id}`} aria-current={id === current ? "true" : undefined} onClick={go(id)}>{title}</a>)}
              </div>
            ))}
          </nav>
        </details>

        <div className="help-body" ref={body}>
          <section id="about" className="card">
            <h2>What AntibiogramJ does</h2>
            <p className="lead">
              AntibiogramJ measures the inhibition zones of disk-diffusion antibiograms (Kirby-Bauer) from a photo of the
              Petri dish and interprets them with the breakpoints of EUCAST or CLSI.
            </p>
            <p>From one image it locates the plate and the antibiotic disks, reads the code printed on each disk,
              measures the diameter of every inhibition zone, and assigns the category S, I or R. Several plates of the
              same isolate form an <b>antibiogram</b>, and antibiograms are grouped in <b>experiments</b>, which can be
              exported to Excel.</p>
            <p className="warn">
              <b>Decision support, not a diagnosis.</b> Every automatic step can be wrong: check the disks, the
              antibiotic codes and each zone before saving, and have a qualified microbiologist validate the results.
              AntibiogramJ is a research tool, not a certified medical device (it has no CE-IVD / FDA clearance) and must
              not be the only basis for clinical decisions.
            </p>
            <h3>What do you want to do?</h3>
            <ul className="help-tasks">
              <li>{link("example", "Try it now, without a photo")}</li>
              <li>{link("photos", "Take a photo that measures well")}</li>
              <li>{link("several-plates", "Analyse several plates of one photo")}</li>
              <li>{link("edit-plate", "Correct a saved plate")}</li>
              <li>{link("report", "Print a report")}</li>
              <li>{link("excel", "Export to Excel")} or {link("whonet", "to WHONET")}</li>
              <li>{link("compare", "Compare strains or treatments")}</li>
              <li>{link("custom-antibiotics", "Add my own antibiotics or blank disks")}</li>
              {MODE === "browser" && <li>{link("data", "Make a backup")} or {link("drive", "use several computers")}</li>}
            </ul>
          </section>

          <section id="example" className="card">
            <h2>Your first analysis</h2>
            <p>No photo at hand? <button className="link" onClick={tryExample}>Try it with an example plate</button>: it creates the
              experiment <i>Example: E. coli plate</i> ({defaultStandard?.name} {defaultStandard?.version}) with the organism and the
              image already filled in.</p>
            <ol>
              <li><b>Organism &amp; image</b>: press <b>Next</b>.</li>
              <li><b>Pre-processing</b>: check that the circle follows the rim of the dish.</li>
              <li><b>Disks</b>: check that there is one circle on each of the 7 disks.</li>
              <li><b>Antibiotics</b>: compare each name with the code printed on its disk.</li>
              <li><b>Inhibition zones</b>: look at each zone, press <b>Confirm this zone</b> in those marked <b>review</b>, and
                then <b>Save plate</b>.</li>
            </ol>
            <p>Compare your result with the {link("example-results", "expected one")}. The same steps are explained with
              screenshots in {link("workflow", "Step by step")}. Delete the experiment when you no longer need it.</p>
            <p className="muted small">
              The example is an <i>Escherichia coli</i> plate on Mueller-Hinton agar with 7 disks: tetracycline (TE 30),
              cefotaxime (CTX 5), cefoxitin (FOX 30), amoxicillin-clavulanic acid (AMC 20-10), chloramphenicol (C 30),
              ceftazidime (CAZ 10) and ampicillin (AMP 10).
            </p>
          </section>

          <section id="photos" className="card">
            <h2>Taking good photos</h2>
            <p>The quality of the measurements depends mostly on the photo. A smartphone is enough if you follow these rules:</p>
            <div className="dos">
              <div>
                <h3>Do</h3>
                <ul>
                  <li><b>Remove the lid</b> to avoid reflections and condensation.</li>
                  <li>Put the plate on a <b>dark, matte, non-reflective background</b> (black cardboard or cloth).</li>
                  <li>Use <b>even, diffuse lighting</b>: daylight or two lamps at the sides; no direct flash.</li>
                  <li>Hold the camera <b>parallel to the plate</b>, right above its centre, so the dish looks round, not oval.</li>
                  <li><b>Centre the plate</b> and let it fill most of the picture, with a small margin around the rim.</li>
                  <li>Focus on the agar surface; the codes printed on the disks must be sharp.</li>
                  <li>Use the full resolution of the camera (at least 1500 × 1500 px for the plate). JPEG, PNG and TIFF are accepted.</li>
                </ul>
              </div>
              <div>
                <h3>Avoid</h3>
                <ul>
                  <li>Shadows of the camera or of your hand over the plate.</li>
                  <li>Bright spots or glare on the agar (move the lights or tilt them).</li>
                  <li>Photos taken at an angle, or with digital zoom.</li>
                  <li>Labels or writing covering the inhibition zones.</li>
                  <li>Heavily compressed images (e.g. sent through messaging apps), which can blur the disk codes.</li>
                  <li>Scaling the image down before uploading it: keep the original file.</li>
                </ul>
              </div>
            </div>
            <h3>Automatic photo checks</h3>
            <p>
              Right after the upload, AntibiogramJ checks the photo and shows a warning (you can still continue) when
              it finds one of these problems:
            </p>
            <ul>
              <li><b>Out of focus</b>: the edges of the disks and of their printed codes are not sharp.</li>
              <li><b>Glare</b>: saturated white areas on the agar that are not disks (reflections of the lamps or of the lid).</li>
              <li><b>Plate outside the photo</b>, <b>plate small in the frame</b> or <b>plate not found</b> (located with the same circle detection as the automatic crop).</li>
              <li><b>Low resolution</b>: the plate is less than 700 pixels across.</li>
            </ul>
            <p className="muted small">
              If you get a warning, the easiest fix is usually to take the photo again following the rules above.
            </p>
          </section>

          <section id="workflow" className="card">
            <h2>Step by step</h2>
            <h3>Before you start: create an experiment</h3>
            <p>On the <Link to="/">Experiments</Link> page press <b>New experiment</b>, give it a name and choose the
              standard ({catalog.standards.map((s) => `${s.name} ${s.version}`).join(", ")}). All the plates of an experiment
              are interpreted with that standard. Then open the experiment and press <b>Add plate</b>, which starts a
              wizard of five steps.</p>

            <h3><span className="step-num">1</span>Organism &amp; image</h3>
            <p>Choose whether the plate belongs to an antibiogram already in the experiment (another plate of the same
              isolate) or to a new one. For a new antibiogram choose the <b>bacteria family / group</b> as named in the
              standard (it selects the breakpoints) and enter the genus and species: some
              breakpoints are only for some species, and the expert system uses them too.
              Strain, sample and comments are optional, and so is <b>Research design</b>, for
              {" "}{link("compare", "comparing groups")}. Then choose or drop the image.</p>
            <Figure src={step1} caption="Step 1 with the example plate: Enterobacterales, Escherichia coli." />

            <h3><span className="step-num">2</span>Pre-processing</h3>
            <p>The Petri dish is located automatically and shown with a cyan circle. Drag the circle to move it and use
              its handle to resize it so that it follows the rim of the dish; everything outside is discarded.
              <b> Automatic selection</b> restores the detected circle, <b>Use the whole image</b> skips the crop.
              Keep <b>Automatic brightness &amp; contrast</b> on unless the image is already well exposed.</p>
            <ul>
              <li><b>Rotate left / right</b> turns the photo by 90° (without losing quality) before it is cropped, e.g. a
                photo taken sideways; the saved plate image keeps that orientation.</li>
              <li>For <b>small adjustments</b> use the arrow buttons of the panel to move the circle and the
                <b> − / +</b> stepper or the number field to change its diameter (in pixels). Hold a button to repeat. On a
                computer the arrow keys move the circle and <kbd>+</kbd> / <kbd>−</kbd> resize it; hold <kbd>Shift</kbd> for
                steps ten times bigger.</li>
            </ul>
            <Figure src={step2} caption="Step 2: the detected plate (cyan circle), with the rotation buttons and the fine-adjustment controls." />

            <h3><span className="step-num">3</span>Disks</h3>
            <p>The antibiotic disks are detected and numbered (magenta). Check that there is exactly one circle per disk
              and that it fits the border of the disk: drag to move it, use the handle to resize it, <b>Add disk</b> and
              click on the image for a missing one, select one and press <b>Delete disk</b> (or <kbd>Delete</kbd>) to
              remove a false detection. The <b>disk diameter</b> (6 mm for standard disks) gives the scale used to
              convert pixels to millimetres, so the disk circles must be accurate. For small adjustments, select a disk and
              use the arrow buttons and the diameter stepper (or the arrow keys, <kbd>+</kbd> / <kbd>−</kbd> and
              <kbd>Shift</kbd>), as in pre-processing.</p>
            <Figure src={step3} caption="Step 3: 7 disks detected (scale 19.6 px/mm); disk 1 is selected and can be fine-tuned with the arrows and the diameter." />

            <h3><span className="step-num">4</span>Antibiotics</h3>
            <p>The code printed on each disk (e.g. <i>FOX 30</i>) is read and matched against the catalogue, including the codes of
              other manufacturers (e.g. BD <i>AN</i> for amikacin). <b>Look at every disk</b>: a wrong antibiotic makes the whole
              result wrong.</p>
            <ul>
              <li><span className="auto">auto</span>: read with high confidence.</li>
              <li><span className="auto review">check</span>: verify it. Either the code could not be read well (the antibiotic is
                then suggested by the look of the disk, and the likely readings are offered as <b>Read as</b> buttons), or its
                content has no breakpoints in the standard, so its zones are not comparable (e.g. <i>CTX 30</i> with EUCAST,
                which uses 5 µg).</li>
              <li><b>To correct a disk</b>, click its antibiotic and type part of the name, the code or the content (<i>cefot</i>,
                <i> CTX</i>, <i>30</i>). Choose with the mouse or with <kbd>↑</kbd> / <kbd>↓</kbd> and <kbd>Enter</kbd>.</li>
              <li><b>The same antibiotic on several disks</b> is allowed: every reading is kept.</li>
              <li><b>blank</b>: tick it for a blank disk impregnated in your lab and choose its antibiotic, usually one of
                {" "}{link("custom-antibiotics", "your own antibiotics")}. Blank disks are not read nor learned.</li>
            </ul>
            <p>When you save the plate, AntibiogramJ learns the look of the confirmed disks, so recognition improves with use.</p>
            {MODE === "browser" && <p className="muted small">The first time, the recognition model (a few MB) is
              downloaded from this site; then it is kept by the browser and works offline. Reading takes about one
              second per disk.</p>}
            <Figure src={step4} caption="Step 4: the codes of the example are recognised; Tetracycline is marked check (verify it) with other readings to choose from." />

            <h3><span className="step-num">5</span>Inhibition zones</h3>
            <p>Each zone is measured automatically. Select an antibiotic in the list or on the image to see its zone
              (yellow) and the breakpoints of the standard as dashed circles: the <span style={{ color: "#2f6fff" }}>blue</span> circle
              is the susceptible limit and the <span style={{ color: "#ff3030" }}>red</span> one the resistant limit.
              If the yellow circle does not follow the edge of the zone, drag its handle or use the slider / number field.
              A zone equal to the disk (6 mm) means there is no inhibition.</p>
            <ul>
              <li><b>Review</b>: the edge of the zone is not clear (reflections, zones that merge or thin growth), or the zone is
                less than 3 mm above the susceptible breakpoint, where a small error could hide a resistant isolate. The disk has
                no category, and the plate cannot be saved, until you adjust the zone or press <b>Confirm this zone</b>.
                Photos taken from above, without reflections, on a dark background need fewer reviews.</li>
              <li><b>Disk diameter</b> (previous steps): the scale of the photo comes from the disks. Measure one with a caliper: if
                they are 6.4 mm instead of 6 mm, every zone is read 6 % short.</li>
              <li><b>Breakpoint</b>: when the standard has several (e.g. meningitis / other indications, iv / oral), choose the right one.
                The one for the species is preselected; <b>choose</b> in the list means that it depends on a species that was not given.
                Give the <b>indication</b> (e.g. uncomplicated UTI) to use its breakpoint.</li>
              <li><b>In brackets</b>, <b>screening test</b> or <b>… only</b> beside a result: its category cannot be reported as an ordinary
                S, I or R. Hover over the mark for the reason and read the breakpoint notes.</li>
              <li><b>Category</b>: automatic from the diameter, or set manually.</li>
              <li><b>Microcolonies</b> and <b>Interpretation</b>: free notes stored with the measurement.</li>
              <li><b>Mark as checked</b> once you have verified the zone; it jumps to the next unchecked antibiotic.</li>
            </ul>
            <p>Press <b>Save plate</b> when all antibiotics are checked (you are warned otherwise).</p>
            <p id="several-plates"><b>Several plates in one photo.</b> Press <b>Save and analyse another plate of this
              photo</b> instead: the plate is saved and the wizard goes back to the first step with the same photo (and the
              same rotation), so you can choose the organism of the next plate (the antibiogram just used is preselected).
              In pre-processing the plates already analysed are shown as green dashed circles and the crop circle is placed
              on another plate; adjust it and continue as usual. Each plate is saved as its own plate record.</p>
            <Figure src={step5} caption="Step 5: the measured zones of the example. Tetracycline and amoxicillin-clavulanic acid show no inhibition (6 mm); cefotaxime, cefoxitin and ampicillin are marked review." />
            <Legend />
          </section>

          <section id="results" className="card">
            <h2>Results and export</h2>
            <p>After saving, the <b>plate view</b> shows the annotated image (disk, zone and breakpoint circles; the label
              of each disk is its code and category) and the table of measurements. <b>Download image</b> saves the
              annotated picture.</p>
            <Figure src={plateView} caption="Plate view of the example, with the antibiotic class of each disk and the resistance phenotypes." height={641} />
            <h3 id="example-results">Expected result of the example plate</h3>
            <p>With {defaultStandard?.name} {defaultStandard?.version}:</p>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Antibiotic</th><th>Code</th><th className="num">Diameter (mm)</th><th>Breakpoints (mm)</th><th>Category</th></tr></thead>
                <tbody>
                  {EXAMPLE_RESULTS.map(([name, code, d, bp, cat]) => (
                    <tr key={code}><td>{name}</td><td>{code}</td><td className="num">{d}</td><td className="muted">{bp}</td>
                      <td><CategoryBadge category={cat} standard={defaultStandard} /></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">These are the automatic diameters, with the category after pressing <b>Confirm this zone</b> in
              the three disks marked <b>review</b>: cefotaxime and ampicillin (unclear edge) and cefoxitin (close to the breakpoint).</p>
            <p className="muted small">Diameters may differ by a few tenths of a millimetre between browsers or versions.
              Tetracycline and chloramphenicol are <i>Not available</i> because EUCAST 16.1 has no zone-diameter
              breakpoints for them in Enterobacterales; create the experiment with EUCAST 6.0 or CLSI 2015 to compare.</p>
            <h3>Experiment view</h3>
            <p>It lists every antibiogram with its plates and all the measurements, the category to report after the expert rules,
              and the expert-system messages. <b>Edit</b> changes the organism data of an antibiogram; plates, antibiograms and
              experiments can be deleted.</p>
            <Figure src={experimentView} caption="Experiment view of the example, with the expert-system messages." height={846} />
            <ul>
              <li><b>Sort</b> the table with a click on a column header; a second click reverses the order and a third goes back to
                the order of the disks. Categories sort S, I, R, and then those without category.</li>
              <li><b>Group by antibiotic class</b> splits the table into penicillins, cephalosporins, carbapenems… in the usual
                order of a report. The order is remembered in this browser.</li>
            </ul>
            <h3 id="excel">Export to Excel</h3>
            <p><b>Export to Excel</b> downloads a workbook with a summary of all the measurements and a sheet per antibiogram. For R or
              Python, the CSV of {link("compare", "Compare groups")} is easier to read: one row per zone.</p>
            <h3 id="report">Print a report</h3>
            <p><b>Print report</b>, in the experiment view, prepares one sheet per antibiogram, and <b>Report</b> that of a single
              one. <b>Print or save as PDF</b> opens the print dialog of the browser: choose “Save as PDF” to get a file. It has the
              category to report after the expert rules, and numbered notes with everything that limits a result. The box “Check
              before using this report” lists what you should solve first. A disk printed with another content than that of the
              breakpoint (such as CTX 30 with the breakpoint of CTX 5) is reported without category. For a quality-control strain
              the zones are compared with their ranges.</p>
            <h3 id="whonet">Export to WHONET</h3>
            <p><b>Export to WHONET…</b>, in the experiment view, makes a file with one row per isolate and its zone diameters for
              WHONET, the surveillance software of the WHO. It first lists what is missing: give the <b>specimen date</b> and
              the <b>specimen type</b> of each antibiogram in step 1 or with <b>Edit</b>. Quality-control strains, blank disks,
              your own antibiotics and the disks WHONET has no code for are left out.</p>
            <p>To import it, open BacLink (it comes with WHONET), press <b>New format</b> and choose the file structure
              “Text (Delimited)”, with the <b>TAB</b> as delimiter, the names of the fields in the first row, one row per isolate,
              disk diffusion and the guideline of your experiment. Match each field with that of WHONET and choose the date
              format Y-M-D. The format is saved for the next files. Check a few isolates in WHONET the first time.</p>
            <h3 id="edit-plate">Correct a saved plate</h3>
            <p><b>Edit plate</b>, in the plate view, opens the saved image with its disks and zones: change an antibiotic, a zone,
              the breakpoint, the category or the notes of a disk, move, add or remove a disk, or correct the disk diameter
              (which changes all the diameters). Nothing is stored until you press <b>Save changes</b>; the previous values are
              not kept. Another antibiotic takes its own breakpoint, and a category you had set by hand for the previous one is
              dropped. Measuring a zone again also replaces the adjustment you had made.</p>
          </section>

          <section id="qc" className="card">
            <h2>Quality control</h2>
            <p>To check the disks, the medium and the reading, test a <b>EUCAST QC strain</b> (for example <i>E. coli</i>
              ATCC 25922, <i>P. aeruginosa</i> ATCC 27853, <i>S. aureus</i> ATCC 29213 or <i>E. faecalis</i> ATCC 29212)
              and mark its antibiogram as a QC strain: choose it in <b>Quality-control strain</b> in the first step of the
              wizard (the organism data are filled in) or with <b>Edit</b> on an existing antibiogram.</p>
            <p>Every zone diameter of a QC antibiogram is then compared with the QC range and target of that strain:
              the <b>QC range</b> column of the plate and experiment views shows ✓ (in range) or ✗ (out of range), the
              experiment view summarises the results, and the Excel export adds the QC strain, range, target and result.
              Diameters are rounded to the whole millimetre. An out-of-range result means the tests of the day must be
              investigated (disk potency, medium, inoculum, incubation, reading) before reporting patient results.</p>
            <p className="muted small">Ranges and targets: <a href={QC_TABLES.url} target="_blank" rel="noreferrer">{QC_SOURCE}</a>,
              routine QC strains, the β-lactamase-producing strains that control the inhibitor of β-lactam–inhibitor
              combinations and the extended QC strains of resistance mechanisms (zone diameters only). They are the same
              whatever breakpoint standard the experiment uses.</p>
          </section>

          <section id="standards" className="card">
            <h2>Standards and categories</h2>
            <p>Each experiment uses one standard: <b>EUCAST 16.1</b> (2026, the default), <b>EUCAST 6.0</b> (2016) or
              <b> CLSI 2015</b>. The breakpoints depend on the organism group, the antibiotic and sometimes the
              indication; when an antibiotic has no zone breakpoint for the group the category is <i>Not available</i>.</p>
            <dl className="cat-defs">
              <dt><CategoryBadge category="Susceptible" standard={null} /></dt>
              <dd>Susceptible, standard dosing regimen: high likelihood of therapeutic success.</dd>
              <dt><CategoryBadge category="Intermediate" standard={defaultStandard} /></dt>
              <dd>EUCAST (since 2019) <b>Susceptible, increased exposure</b>: success is likely when exposure is increased
                (higher dose or concentration at the site of infection). In EUCAST 6.0 and CLSI it is shown as
                <b> Intermediate</b>: uncertain therapeutic effect.</dd>
              <dt><CategoryBadge category="Resistant" standard={null} /></dt>
              <dd>Resistant: high likelihood of therapeutic failure.</dd>
              <dt><CategoryBadge category="Not available" standard={null} /></dt>
              <dd>No zone-diameter breakpoint in the standard for this organism and antibiotic (MIC may be required).</dd>
            </dl>
            <p>With EUCAST a zone is S when its diameter is ≥ the S breakpoint and R when it is &lt; the R breakpoint; with
              CLSI, S is ≥ S and R is ≤ R. When both EUCAST breakpoints are equal there is no I category.
              The circles on the images use these colours:</p>
            <Legend />
            <p><b>Reinterpret with…</b> (experiment page) creates a copy of an experiment whose stored diameters are
              categorised with another standard, for example to see older results with the current EUCAST breakpoints.
              The original experiment does not change, and every result of the copy shows its first category and standard
              in the <b>Original</b> column (also in the Excel export). Categories set by hand are recalculated; antibiotics
              without a breakpoint in the new standard become <i>Not available</i>.</p>
          </section>

          <section id="custom-antibiotics" className="card">
            <h2>Your own antibiotics and blank disks</h2>
            <p>The <Link to="/antibiotics">Antibiotics</Link> page (top bar) keeps the antibiotics that are not in the
              standards — for example those you impregnate on <b>blank disks</b> — with the zone-diameter breakpoints of
              your laboratory. Each one has a name, a code (the label drawn on the plate), the disk content and a drug class,
              and S and R breakpoints in mm either for <b>all families</b> or for particular bacteria families (the one of
              the family is used first). Add them by hand with <b>New antibiotic</b>, or download the <b>Excel template</b>,
              fill in one row per breakpoint and <b>Import</b> it (antibiotics with the same name and disk content are
              updated). {MODE === "browser" ? "They are stored in this browser and included in backups and Google Drive copies." : "They belong to your account."}</p>
            <p>They appear first in the antibiotic list of step 4. Their results are categorised with the S/R rules of the
              experiment's standard (EUCAST: S ≥ S, R &lt; R; CLSI: S ≥ S, R ≤ R) and are labelled <b>custom</b> in the
              results and <i>Custom breakpoints (lab-defined, not EUCAST/CLSI)</i> in the Excel export, which also lists
              their breakpoints in a sheet of their own. The expert rules, the resistance phenotypes and the EUCAST QC
              ranges do not use them. A reinterpretation keeps their breakpoints. Editing the breakpoints does not change
              results already saved; an antibiotic used by saved results cannot be deleted.</p>
            <p><b>The same antibiotic on several disks.</b> Every reading is shown (marked ×2, ×3…). The expert rules use
              the most resistant category (and the phenotypes the smallest zone), and warn when the readings of an
              antibiotic disagree; QC checks each reading.</p>
          </section>

          <section id="expert" className="card">
            <h2>Expert system</h2>
            <p>For each antibiogram the expert system checks the results of all its plates against the EUCAST expected
              resistant and susceptible phenotypes and the EUCAST expert rules (resistance mechanisms are in the
              {" "}{link("phenotypes", "Resistance phenotypes")} panel). It shows messages such as:</p>
            <ul>
              <li><b>Unexpected susceptible / resistant</b>: a result that contradicts the intrinsic phenotype of the species; check the identification and the test.</li>
              <li><b>Resistance mechanism</b>: e.g. a positive cefoxitin screen in staphylococci (methicillin resistance).</li>
              <li><b>Inference</b>: categories that can be deduced for agents not tested (e.g. ampicillin R → piperacillin R).</li>
              <li><b>Technical uncertainty</b>: the zone falls in an EUCAST Area of Technical Uncertainty.</li>
            </ul>
            <p>Some rules need the genus and species (use <b>Edit</b> on the antibiogram) or the result of a
              supplementary test (open <b>Supplementary tests</b> and record it). Rules never change the measurements: they
              suggest the category to report, shown in the <b>Reported</b> column with an asterisk. In the example,
              ampicillin R infers piperacillin R (and the low cefotaxime and ceftazidime zones give a positive ESBL
              screening in the Resistance phenotypes panel). The expert rules are decision support and must be reviewed by a microbiologist.</p>
          </section>

          <section id="phenotypes" className="card">
            <h2>Resistance phenotypes (ESBL, AmpC, carbapenemases)</h2>
            <p>Under the expert system, the <b>Resistance phenotypes</b> panel applies the{" "}
              <a href="https://www.eucast.org/bacteria/important-additional-information/resistance-detection/" target="_blank" rel="noreferrer">EUCAST
              guidelines for detection of resistance mechanisms v2.01 (July 2017)</a> and the EUCAST guidance on the combination
              disk test for ESBL (2019) to all the plates of the antibiogram. Each phenotype shows its result, the step
              reached and, under <b>Why</b>, the zones that triggered it with the cut-off and section of the guideline.</p>
            <p>The <b>screening</b> with the routine disks says what to investigate; the <b>confirmation</b> with combination disks gives a
              presumptive result; <b>indeterminate</b> means that a test is missing, and the panel says which one.</p>
            <details className="more"><summary>Cut-offs, combination disks and indeterminate results</summary>
            <ul>
              <li><b>Screening</b> uses the routine disks: a zone below the screening cut-off means "investigate", not "detected".
                ESBL (Enterobacterales): cefotaxime 5 µg &lt; 21, ceftriaxone 30 µg &lt; 23, ceftazidime 10 µg &lt; 22 or
                cefpodoxime 10 µg &lt; 21 mm (section 3.4.1). Carbapenemases: meropenem 10 µg &lt; 28 mm (25-27 mm only if
                resistant to piperacillin-tazobactam and/or temocillin; ertapenem &lt; 25 mm as an alternative) (section 2.4.1).
                AmpC (<i>E. coli</i>, <i>K. pneumoniae</i>, <i>P. mirabilis</i>, <i>Salmonella</i>, <i>Shigella</i>): cefoxitin 30 µg &lt; 19 mm
                with cefotaxime or ceftazidime R (section 4.4). MRSA: <i>S. aureus</i> with cefoxitin 30 µg &lt; 22 mm (section 7.4.1).</li>
              <li><b>Confirmation</b> uses combination disks, which are in the antibiotic list of the wizard under
                <i> Resistance mechanism tests</i> (they have no breakpoints, so their category is <i>Not available</i>).
                Each one is compared with its plain disk (same content) on the same plate, or on another plate of the same
                antibiogram; the panel lists the pairs and the zone increase.
                <ul>
                  <li>ESBL: cefotaxime 5 µg and ceftazidime 10 µg ± clavulanic acid 10 µg; positive if the zone increases
                    ≥ 5 mm for one or both. Species with chromosomal AmpC (<i>Enterobacter</i>, <i>C. freundii</i>, <i>M. morganii</i>,
                    <i>Providencia</i>, <i>Serratia</i>, <i>H. alvei</i>) and cefoxitin-resistant isolates need cefepime 30 µg ±
                    clavulanic acid. A double-disk synergy test is recorded under <b>Supplementary tests</b>.</li>
                  <li>Carbapenemases: meropenem 10 µg ± dipicolinic acid or EDTA (metallo-β-lactamase), ± boronic acid
                    (KPC/class A), ± cloxacillin (AmpC + porin loss), a double inhibitor (with no cloxacillin synergy: MBL + KPC) and temocillin 30 µg (no synergy and zone &lt; 11 mm:
                    OXA-48-like; ≥ 11 mm: ESBL + porin loss), as in Table 2 of the guideline. EUCAST leaves the definition
                    of synergy to the package insert of each product: choose its cut-off under <b>Supplementary tests</b>
                    (<i>Synergy cut-off of the meropenem inhibitor disks</i>); until then the increases are shown but not classified.</li>
                  <li>AmpC: record the cloxacillin/boronic acid synergy test under Supplementary tests.</li>
                </ul></li>
              <li><b>Indeterminate</b> means that the tests done do not allow a conclusion (a required combination disk is
                missing, no clear synergy, synergy with several inhibitors); the panel says which test to add. Results of
                other methods (gradient, colorimetric, immunochromatographic, molecular) are recorded under Supplementary tests and
                take precedence (a carbapenemase of unknown type takes its type from the disks when they give one).</li>
            </ul>
            </details>
            <details className="more"><summary>Worked example</summary>
            <p>An <i>E. coli</i> with cefotaxime 5 µg 15 mm and ceftazidime 10 µg 18 mm is <i>ESBL screening
              positive</i>. Adding cefotaxime-clavulanic acid 5-10 µg (24 mm) and ceftazidime-clavulanic acid 10-10 µg (20 mm)
              gives +9 and +2 mm: <i>ESBL producer (presumptive)</i>, because cefotaxime increased ≥ 5 mm. A <i>K. pneumoniae</i> with
              meropenem 18 mm (&lt; 25 mm, always investigate) and meropenem + dipicolinic acid 25 mm (+7), + boronic acid
              19 mm (+1), + cloxacillin 18 mm (0) is, with a synergy cut-off of 5 mm from the package insert, a
              <i> metallo-β-lactamase (presumptive)</i>.</p>
            </details>
            <details className="more"><summary>Set ESBL by hand (ESBL decision)</summary>
            <p>Open <i>ESBL decision</i> in the panel to set ESBL by hand when the laboratory knows
              better than the disks: <i>ESBL producer (confirmed)</i>, e.g. confirmed by PCR elsewhere, or <i>Not an ESBL
              producer (excluded)</i>, an exception such as the chromosomal K1 enzyme of <i>K. oxytoca</i>. Write the reason.
              The manual decision takes precedence over the disks and the recorded tests; the automatic result is still
              shown next to it and in the evidence, with a note when they disagree. <i>Reporting of ESBL producers</i> is
              <i> as tested</i> by default, as in the EUCAST expert rules v3; with <i>Report penicillins, cephalosporins and
              aztreonam resistant</i> (the former CLSI practice) the expert rules report those agents resistant in ESBL
              producers (detected or confirmed by hand), except temocillin, mecillinam, cefoxitin, cefiderocol and the
              inhibitor combinations, and an isolate excluded by hand is reported as tested. The decision, its reason and
              the policy are saved with the antibiogram, in the Excel export and in the backups.</p>
            </details>
            <p>Phenotypes are presumptive results for infection control and surveillance: they never change the measured
              categories (only the ESBL reporting policy above changes the <b>Reported</b> column), and must be confirmed,
              genotypically for carbapenemases and whenever the result is unclear. They are in the
              Excel export (a section per antibiogram and a <i>Phenotypes</i> sheet) and their inputs (measurements and
              supplementary tests) are in the backups.</p>
          </section>

          <section id="compare" className="card">
            <h2>Replicates and comparison of groups</h2>
            <p>For research: do the zones differ between strains, treatments or compounds? <b>Compare groups</b>, in the experiment
              view, answers in millimetres. It does not use the S/I/R categories, and a statistical difference is not a clinical one.</p>
            <h3>Three words you need</h3>
            <dl className="help-terms">
              <dt>Group</dt><dd>A strain with a <b>condition</b>: what you change, for example <i>2% NaCl</i>.</dd>
              <dt>Biological replicate</dt><dd>An independent culture. These are your data: n is the number of them.</dd>
              <dt>Technical replicate</dt><dd>Several disks or plates of the same culture. They are averaged into one value.</dd>
            </dl>
            <p><b>Example.</b> You grow three cultures of a strain and put two cefotaxime disks on the plate of each one: n is 3, not 6.
              Counting the six disks as independent would show differences that do not exist.</p>
            <h3>How to do it</h3>
            <ol>
              <li>Save the plates as usual, in one experiment. Give each treatment its own antibiogram.</li>
              <li>Open <b>Compare groups</b> and fill in the <b>Design</b> table: the condition of each antibiogram and the biological
                replicate of each plate. If every plate comes from its own culture, press <b>Each plate is a biological
                replicate</b>. Then <b>Save design</b>. (You can also write them in step 1, under <b>Research design</b>.)</li>
              <li>Choose the disk, the groups and, if you have one, the control: with it, each group is compared only with the
                control, which makes fewer comparisons.</li>
              <li>Choose the method <b>before</b> looking at the results.</li>
            </ol>
            <p>Nothing is calculated until every plate compared has its biological replicate.</p>
            <Figure src={compareView} caption="Compare groups with invented data: one dot per biological replicate, the mean and its 95% confidence interval; below, the tables." width={946} height={852} />
            <p>In this example 4% NaCl gives larger zones than the control (+5.0 mm, between +4.1 and +5.8), while the data for 2% NaCl
              (+0.7 mm, between −0.1 and +1.5) are not enough to say whether it changes them.</p>
            <h3>How to read the result</h3>
            <ul>
              <li><b>Difference (mm)</b> and its <b>95% CI</b>: look at them first. They say how large the effect may be. If the interval
                includes 0, the data are compatible with no difference.</li>
              <li><b>p (Holm)</b>: use this one when there are several comparisons; it is corrected for all those of the disk. It is
                not corrected for the other disks you test.</li>
              <li><b>A large p does not prove that the zones are equal</b>: with three replicates only large differences are likely to
                be detected.</li>
              <li><b>Yellow messages</b> say what may change your conclusion: few replicates, disks without zone, paired data…</li>
            </ul>
            <h3>Which method?</h3>
            <ul>
              <li><b>Welch</b> (default) compares means and does not assume equal variances.</li>
              <li><b>Ranks</b> (Mann-Whitney, Kruskal-Wallis) is an option when there are disks without zone or extreme values, but it
                needs more replicates: with 3 against 3 the smallest possible p is 0.1.</li>
              <li><b>Pairs, blocks or two factors</b> are not analysed here. Press <b>Export CSV</b> and use R, Python or another
                program.</li>
            </ul>
            <p>The figure downloads as SVG or PNG; its caption is not in the PNG. The <b>text for the methods section</b> describes what
              was done with your data: check it before using it.</p>
          </section>

          <section id="data" className="card">
            <h2>Where your data is</h2>
            <p>If you reload or leave the page in the middle of an analysis, open <b>Add plate</b> in the same experiment
              and click <b>Continue it</b>. The unfinished analysis is kept only in this browser, for up to 30 days.</p>
            {MODE === "browser" ? (
              <>
                <p>This version runs entirely in your browser: images are analysed on your computer and there is no
                  AntibiogramJ server that receives them. Experiments, images and learned disk templates are stored in
                  this browser's storage (IndexedDB), only for this browser profile on this computer. They are sent
                  only to your own Google Drive, and only if you connect it (see {link("drive", "Google Drive and phone")}).</p>
                <ul>
                  <li><b>Back up</b> (Experiments page) saves everything to a .zip file. Do it regularly, or save to Google Drive.</li>
                  <li><b>Restore</b> adds the experiments of a backup file (.zip, or .json from earlier versions); use it to move your data to another computer or browser.</li>
                  <li>Clearing the browsing data / site data, using a private window, or uninstalling the browser deletes
                    the data. Some browsers may also evict storage when the disk is almost full.</li>
                </ul>
              </>
            ) : (
              <p>This version stores your experiments and images on the AntibiogramJ server of your organisation, in
                your account. Sign in with the same account from any computer to see them; ask the administrator about
                backups.</p>
            )}
          </section>

          {MODE === "browser" && (
            <section id="drive" className="card">
              <h2>Google Drive and phone</h2>
              <p>Connecting your Google Drive is optional. It lets you keep copies of your experiments, work on the same
                experiments on several computers, share an experiment with a colleague, and take photos with your phone to
                analyse them later on the computer.</p>
              <h3>Backups in Google Drive</h3>
              <ul>
                <li>On the Experiments page click <b>Connect Google Drive</b> and choose your account. AntibiogramJ asks
                  only for access to the files it creates (it cannot see your other files) and puts them in the folder
                  <i>AntibiogramJ</i> of your Drive.</li>
                <li><b>Save all to Drive</b> saves every experiment (with the learned disk codes) to a new file in
                  <i>AntibiogramJ/Backups</i>. <b>Save to Drive</b> on an experiment saves only that experiment, always
                  in the same file.</li>
                <li>Tick the <b>auto-save</b> option to update an experiment's file every time you save a plate. If you
                  are offline or the Google session has expired (after about one hour) the changes wait and are sent when
                  you reconnect.</li>
                <li><b>Load from Drive</b> lists the backups and adds the experiments you choose to this browser. Nothing
                  is overwritten: an experiment that is already here is added as a copy.</li>
                <li>If the same experiment is saved from two computers, the second one does not overwrite the first: its
                  version is stored as a separate <i>conflict copy</i> so that you can choose which one to keep.</li>
              </ul>
              <h3>The same experiments on several computers</h3>
              <ul>
                <li>Tick <b>Keep all experiments in sync with Google Drive</b> on each computer (connected to the same
                  Google account). Each experiment is kept in a file in <i>AntibiogramJ/Sync</i>: new experiments, new
                  plates, changes and deletions on one computer appear on the others.</li>
                <li>The app syncs when you connect, a few seconds after you save a plate and every couple of minutes; click
                  <b>Sync now</b> before you leave a computer or to see the latest changes straight away. Reopen an
                  experiment page to see changes that arrived while it was open.</li>
                <li>If the same experiment was changed on two computers before they synced, both versions are kept: the
                  one in Drive keeps the name and yours is added as <i>"… (conflict copy, computer, date)"</i>. Delete the
                  one you do not need. An experiment deleted on one computer but changed on another comes back.</li>
                <li>The Google session lasts about an hour. It is renewed by itself the next time you click or type in
                  AntibiogramJ near the end of that hour: a Google window may open and close by itself. If the browser
                  blocks it, click <b>Reconnect</b> (and allow pop-ups for this site). Changes made meanwhile are sent then.</li>
              </ul>
              <h3>Share an experiment with a colleague</h3>
              <ol>
                <li>Open the experiment, click <b>Share…</b>, type your colleague's Google account e-mail and choose
                  <b>Can view</b> or <b>Can edit</b>. Google sends them an e-mail with a link (untick it to share quietly).
                  The list below shows who has access; <b>Remove</b> takes it away.</li>
                <li>Your colleague opens the link (or AntibiogramJ → <b>Open shared experiment…</b>), connects their
                  Google Drive and chooses the experiment in Google's window. This gives AntibiogramJ access to that file
                  only. The experiment is added to their browser and kept up to date.</li>
                <li>With <b>Can edit</b>, the plates your colleague adds reach you when you both sync. With <b>Can
                  view</b>, their changes stay in a <i>"my copy"</i> experiment of theirs. If they remove it, it disappears
                  only from their browser; if you delete it, they keep their copy.</li>
                <li>Once your colleague has opened an experiment you shared, the next ones you share with them are also
                  announced inside their AntibiogramJ, at the top of the page (<i>"… shared the experiment … with you.
                  Open it"</i>), the next time their experiments sync. The first one only arrives by Google's e-mail:
                  Google does not let AntibiogramJ see a shared file before the person chooses it. The notices can be
                  turned off with <b>Tell me when someone shares another experiment with me</b>.</li>
                <li>Share only sample codes, never patient-identifying data, and follow your institution's rules on
                  sharing data.</li>
              </ol>
              <h3>Take photos with the phone, analyse them on the computer</h3>
              <ol>
                <li>On the phone, open this same address, tap <b>Capture</b> and connect the same Google account.</li>
                <li>Type the organism, strain and sample, then <b>Take photo</b> (one plate per photo; several photos per
                  batch are fine) and <b>Send to the inbox</b>. The photos are reduced to a size that keeps all the detail
                  the analysis needs (tick <i>Also upload the original</i> to keep the full photo). Without connection
                  they wait on the phone and are sent automatically later.</li>
                <li>On the computer, open <b>Inbox</b>, choose the experiment and click <b>Analyse</b>: the usual steps
                  open with the photo and the organism already filled in. When the plate is saved the photo is moved to
                  <i>AntibiogramJ/Inbox/Processed</i>.</li>
              </ol>
              <p>Without Google Drive, copy the photos to the computer (cable, AirDrop, USB stick…) and use <b>Inbox →
                Photos on this computer → Add photos</b> to queue several photos and analyse them one by one.</p>
              <p className="warn">Privacy: your data goes only to your own Google Drive (and to the people you share an
                experiment with); neither the developers nor anyone else receives it. Do not type patient names or other identifying data: use your laboratory's
                sample codes, and follow your institution's rules about storing images in cloud services.
                Read the <a href="privacy.html" target="_blank" rel="noreferrer">privacy policy</a>. You can remove
                AntibiogramJ's access at any time with <b>Disconnect</b> or in your Google account settings.</p>
            </section>
          )}
          {MODE === "browser" && <InstallSection />}

          <section id="faq" className="card faq">
            <h2>FAQ and troubleshooting</h2>
            <details>
              <summary>An antibiotic code is not recognised or is wrong</summary>
              <p>Choose the right antibiotic in step 4, or one of the <b>Read as</b> suggestions. Recognition depends on
                the codes being sharp and readable: take the photo in focus, without glare on the disks, and avoid
                heavily compressed images. Disks marked <span className="auto review">check</span> were not read with
                confidence: always verify them. AntibiogramJ learns from the codes you confirm, so the same disks are
                recognised better next time. If your antibiotic is not in the list, add it to
                {" "}{link("custom-antibiotics", "your own antibiotics")}.</p>
            </details>
            <details>
              <summary>A zone is missing, too small or too large</summary>
              <p>Drag the handle of the yellow circle in step 5 or type the diameter. Zones with fuzzy edges, overlapping
                zones, swarming or microcolonies are hard to measure automatically: always check them. Read the edge as
                indicated by the standard (EUCAST: the point of complete inhibition seen by the naked eye).</p>
            </details>
            <details>
              <summary>I cannot save the plate</summary>
              <p>Some zone is still marked <b>review</b>. Select it, adjust it or press <b>Confirm this zone</b>, and save again.</p>
            </details>
            <details>
              <summary>All the zones are a little too small or too large</summary>
              <p>The scale comes from the disks. Check in step 3 that each circle fits its disk, and that the <b>disk diameter</b> is that of
                your disks, measured with a caliper.</p>
            </details>
            <details>
              <summary>The category is “Not available”</summary>
              <p>The standard has no zone breakpoint for that antibiotic, content and organism. Check the bacteria family, the content
                of the disk and, if the breakpoint is only for some species, the genus and species. See {link("standards", "Standards and categories")}.</p>
            </details>
            <details>
              <summary>Compare groups does not calculate anything</summary>
              <p>Some plate has no biological replicate. Give it in the <b>Design</b> table and press <b>Save design</b>. A group with only
                one biological replicate is shown but not compared.</p>
            </details>
            <details>
              <summary>A disk is missing, or something that is not a disk was detected</summary>
              <p>In step 3 use <b>Add disk</b> and click on the centre of the missing disk, or select the false detection
                and press <b>Delete disk</b>. Make sure every circle fits its disk: the scale (px/mm) is computed from them.</p>
            </details>
            <details>
              <summary>The plate is not found or the crop is wrong</summary>
              <p>Adjust the cyan circle by hand in step 2, or use <b>Use the whole image</b>. A dark background and
                a centred plate make the automatic detection reliable.</p>
            </details>
            <details>
              <summary>My experiments disappeared</summary>
              <p>{MODE === "browser"
                ? "The data lives in the storage of the browser where you created it. Check you are using the same browser, profile and address (not a private window). If the site data was cleared it can only be recovered from a backup file (Restore)."
                : "Check that you are signed in with the same account. Contact the administrator of the server if the data is still missing."}</p>
            </details>
            <details>
              <summary>Which browsers work?</summary>
              <p>Recent versions of Chrome, Edge, Firefox and Safari on a computer (Windows, macOS, Linux). The analysis
                needs WebAssembly, Web Workers and IndexedDB; it also works on tablets and recent phones, but large
                images are slower and editing circles is easier with a mouse.{MODE === "browser" && " The first analysis downloads the image processing engine (about 10 MB), which is then cached."}</p>
            </details>
            <details>
              <summary>Can I use AntibiogramJ for clinical reports?</summary>
              <p>Only as an aid: the measurements and categories must be checked by qualified staff following your
                laboratory's procedures. AntibiogramJ is not a certified medical device.</p>
            </details>
            <details>
              <summary>Dark mode</summary>
              <p>The button at the right of the top bar (a half-filled circle, a sun or a moon) chooses the colours:
                as the system (light or dark, the default), always light, or always dark; each click goes to the next. The choice is kept in this browser.</p>
            </details>
            <details>
              <summary>Is there a Spanish version?</summary>
              <p>Not yet: the interface is in English.</p>
            </details>
          </section>

          <section id="cite" className="card">
            <h2>How to cite</h2>
            <p>If you use AntibiogramJ in a publication, please cite:</p>
            <p>{CITATION.split("doi:")[0]}<a href={`https://doi.org/${CITATION.split("doi:")[1]}`} target="_blank" rel="noreferrer">doi:{CITATION.split("doi:")[1]}</a></p>
            <p className="muted small">Say also that you used the web version, the breakpoint standard and its version, and whether you
              corrected zones by hand.</p>
          </section>
        </div>
      </div>
    </div>
  );
}

function InstallSection() {
  const pwa = usePwa();
  const [persisted, requestPersistence] = usePersistentStorage();
  const standalone = isStandalone();
  return (
    <section id="install" className="card">
      <h2>Phones, tablets and offline use</h2>
      <p>AntibiogramJ works on phones and tablets: in step 1, <b>Take photo</b> opens the camera. In the editor,
        pinch with two fingers (or use the <b>+</b> button) to zoom in, drag with one finger to move around, and tap
        near a disk to select it. Large photos are reduced to 4000 pixels before the analysis.</p>
      <p>You can also <b>install</b> it as an app: it then opens from the home screen in its own window and works
        without an internet connection (everything it needs, about 12 MB, is downloaded once).</p>
      {standalone ? (
        <p className="ok">You are using the installed app.</p>
      ) : pwa.canInstall ? (
        <p><button className="primary" onClick={promptInstall}>Install AntibiogramJ</button></p>
      ) : null}
      <div className="install-steps">
        <div>
          <h3>iPhone and iPad (Safari)</h3>
          <ol>
            <li>Open this page in <b>Safari</b>.</li>
            <li>Tap the <b>Share</b> button (square with an arrow).</li>
            <li>Choose <b>Add to Home Screen</b> and confirm.</li>
          </ol>
        </div>
        <div>
          <h3>Android (Chrome) and computers (Chrome, Edge)</h3>
          <ol>
            <li>Open the browser menu (⋮).</li>
            <li>Choose <b>Install app</b> or <b>Add to Home screen</b>.</li>
          </ol>
        </div>
      </div>
      <p className="warn"><b>On iPhone and iPad, install the app to keep your data.</b> Safari deletes the data of web
        sites that have not been used for 7 days; the experiments of an app added to the Home Screen are not deleted
        that way. The installed app has its own storage, separate from Safari's: to move experiments between the two,
        use Back up and Restore (Experiments page).</p>
      <p className="small muted">
        Storage of this browser:{" "}
        {persisted === null ? "unknown" : persisted ? <b>persistent</b> : <>best effort (may be cleared when the device is low on space){" "}
          <button className="link" onClick={requestPersistence}>ask to keep it</button></>}.
        {" "}When a new version is published, a <b>Reload</b> banner appears at the top.
      </p>
    </section>
  );
}
