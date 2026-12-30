// Publishes the version in src/manifest.json as a GitHub release with the unsigned xpi and its sha256. Run it through `just release <notes file>`; RELEASE_DRY_RUN=1 stops before the tag.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

class Refusal extends Error {}

interface Release {
    readonly isDraft: boolean;
}

interface Published {
    readonly local_tag: string | null;
    readonly remote_tag: string | null;
    readonly release: Release | null;
}

const output_of = (command: string, args: readonly string[]): string => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const run_shown = (command: string, args: readonly string[], cwd?: string): void => void execFileSync(command, args, { cwd, stdio: "inherit" });
const stderr_of = (error: unknown): string => String((error as { stderr?: unknown }).stderr ?? error).trim();

function read_version(): string {
    const [manifest, package_json] = ["src/manifest.json", "package.json"].map((file) => (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version);
    if (manifest !== package_json) throw new Refusal(`src/manifest.json has version ${manifest} and package.json has ${package_json}. They must agree.`);
    if (!/^\d+\.\d+\.\d+$/.test(manifest!)) throw new Refusal(`version '${manifest}' is not x.y.z.`);
    return manifest!;
}

function release_files(version: string, commit: string) {
    const dir = `release-assets/v${version}-${commit.slice(0, 7)}`;
    const xpi_name = `desertbird-${version}.xpi`;
    return { dir, xpi_name, xpi: `${dir}/${xpi_name}`, sha256: `${dir}/${xpi_name}.sha256`, notes: `${dir}/notes.md` };
}

function create_command(tag: string, files: ReturnType<typeof release_files>): string[] {
    // --verify-tag: gh must use the pushed tag and never make one of its own.
    return ["release", "create", tag, files.xpi, files.sha256, "--verify-tag", "--title", tag, "--notes-file", files.notes];
}

function read_release(tag: string): Release | null {
    try {
        // `gh release view` also finds a draft, which the releases/tags API does not.
        return JSON.parse(output_of("gh", ["release", "view", tag, "--json", "isDraft"])) as Release;
    } catch (error) {
        if (stderr_of(error).includes("release not found")) return null;
        throw new Refusal(`could not look up release ${tag}: ${stderr_of(error)}`);
    }
}

function read_published(tag: string): Published {
    const local_tag = output_of("git", ["for-each-ref", "--format=%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)", `refs/tags/${tag}`]) || null;
    // An annotated tag lists its own object first and the commit, as ^{}, after it.
    const remote_lines = output_of("git", ["ls-remote", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).split("\n").filter(Boolean);
    const remote_tag = remote_lines.at(-1)?.split("\t")[0] ?? null;
    return { local_tag, remote_tag, release: read_release(tag) };
}

/** The commit whose release is still to be made, or why an existing tag or release leaves nothing to finish. */
function unfinished_commit(tag: string, { local_tag, remote_tag, release }: Published): { readonly commit: string } | { readonly stop: string } {
    if (release !== null && !release.isDraft) return { stop: `${tag} is already released. A new release needs a new version.` };
    const commit = remote_tag ?? local_tag;
    if (commit === null) return { stop: `A release ${tag} exists without a tag. Look at 'gh release view ${tag}' and remove or publish it by hand.` };
    if (local_tag !== null && remote_tag !== null && local_tag !== remote_tag) {
        return { stop: `The local tag ${tag} is on ${local_tag} and origin's is on ${remote_tag}. Find out which is right before anything else.` };
    }
    return { commit };
}

/** The commands that publish the files already built for `commit`. */
function finish_advice(version: string, commit: string, { remote_tag, release }: Published): string {
    const tag = `v${version}`;
    const files = release_files(version, commit);
    const delete_draft = `gh release delete ${tag} --yes`;
    const steps: string[] = [];
    const lines = [`To finish ${tag} (commit ${commit}), run in ${process.cwd()}:`];
    if (remote_tag === null) steps.push(`git push origin refs/tags/${tag}`);
    // A draft was never public and may hold a partial asset, so it is made again whole. Without --cleanup-tag the tag stays.
    if (release !== null) steps.push(delete_draft);
    // gh can report "release not found" when the lookup itself failed.
    else lines.unshift(`First look for a draft ${tag} in 'gh release list', and delete one with '${delete_draft}'.`);
    steps.push(`gh ${create_command(tag, files).join(" ")}`);
    return [...lines, ...steps.map((step) => `  ${step}`)].join("\n");
}

function check_checkout(): string {
    if (output_of("git", ["status", "--porcelain"]) !== "") throw new Refusal("the tree has uncommitted or untracked files.");
    const branch = output_of("git", ["branch", "--show-current"]);
    if (branch !== "main") throw new Refusal(`the branch is '${branch || "(detached HEAD)"}', not main.`);
    run_shown("git", ["fetch", "--quiet", "origin", "main"]);
    const head = output_of("git", ["rev-parse", "HEAD"]);
    const origin_head = output_of("git", ["rev-parse", "FETCH_HEAD"]);
    if (head !== origin_head) throw new Refusal(`main (${head}) is not level with origin/main (${origin_head}).`);
    return head;
}

// A clone holds the committed files only, so nothing ignored or left over in this checkout can reach the xpi.
function build_xpi(commit: string, destination: string): void {
    const scratch = mkdtempSync(join(tmpdir(), "desertbird-release-"));
    try {
        const tree = join(scratch, "tree");
        run_shown("git", ["clone", "--quiet", process.cwd(), tree]);
        run_shown("git", ["checkout", "--quiet", "--detach", commit], tree);
        run_shown("just", ["test"], tree);
        run_shown("just", ["build"], tree);
        copyFileSync(join(tree, "dist", "desertbird.xpi"), destination);
    } catch (error) {
        throw new Refusal(`the check or build failed, so nothing was published: ${(error as Error).message}`);
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

function read_notes(path: string): string {
    const notes = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (notes.trim() === "") throw new Refusal(`the notes file ${path} is missing or empty.`);
    return notes;
}

function write_release_files(version: string, commit: string, notes: string) {
    const files = release_files(version, commit);
    mkdirSync(files.dir, { recursive: true });
    writeFileSync(files.notes, notes);
    build_xpi(commit, files.xpi);
    const hash = createHash("sha256").update(readFileSync(files.xpi)).digest("hex");
    writeFileSync(files.sha256, `${hash}  ${files.xpi_name}\n`);
    return { files, hash };
}

// An earlier run stopped, or someone else tagged. The files are built again rather than trusted, and publishing them is left to the person.
function refuse_existing(version: string, published: Published, notes_source: string): never {
    const tag = `v${version}`;
    const exists = `the tag or release ${tag} already exists.`;
    const unfinished = unfinished_commit(tag, published);
    if ("stop" in unfinished) throw new Refusal(`${exists}\n${unfinished.stop}`);
    const notes = read_notes(notes_source);
    console.error(`release: ${exists} Building its files again from commit ${unfinished.commit}.`);
    // A tag that is only on origin can name a commit this checkout does not have yet.
    if (published.remote_tag !== null) run_shown("git", ["fetch", "--quiet", "origin", `refs/tags/${tag}`]);
    write_release_files(version, unfinished.commit, notes);
    throw new Refusal(finish_advice(version, unfinished.commit, published));
}

function release(notes_argument: string | undefined, dry_run: boolean): void {
    if (notes_argument === undefined) throw new Refusal("give the release notes file: just release <notes file>");
    const notes_source = resolve(process.env["RELEASE_FROM"] ?? process.cwd(), notes_argument);
    process.chdir(output_of("git", ["rev-parse", "--show-toplevel"]));
    const version = read_version();
    const tag = `v${version}`;

    try {
        output_of("gh", ["auth", "status"]);
    } catch (error) {
        throw new Refusal(`gh is missing or not logged in: ${stderr_of(error)}`);
    }
    // Before the checkout rules: a run that stopped half way must learn how to finish even after main has moved on.
    const published = read_published(tag);
    if (published.local_tag !== null || published.remote_tag !== null || published.release !== null) {
        refuse_existing(version, published, notes_source);
    }
    const commit = check_checkout();
    const { files, hash } = write_release_files(version, commit, read_notes(notes_source));

    if (dry_run) {
        console.log(`dry run: nothing was tagged, pushed or published. A real run would do this for commit ${commit}:`);
        console.log(`  git tag ${tag} ${commit}\n  git push origin refs/tags/${tag}\n  gh ${create_command(tag, files).join(" ")}`);
        console.log(`  sha256: ${hash}  ${files.xpi_name}`);
        return;
    }

    run_shown("git", ["tag", tag, commit]);
    try {
        run_shown("git", ["push", "origin", `refs/tags/${tag}`]);
        run_shown("gh", create_command(tag, files));
    } catch (error) {
        let state: Published;
        try {
            state = read_published(tag);
        } catch (lookup_error) {
            console.error(`release: ${(lookup_error as Error).message}`);
            state = { local_tag: commit, remote_tag: null, release: null };
        }
        const unfinished = unfinished_commit(tag, state);
        const advice = "stop" in unfinished ? unfinished.stop : finish_advice(version, unfinished.commit, state);
        throw new Refusal(`publishing ${tag} failed: ${(error as Error).message}\n${advice}`);
    }
    console.log(`released ${tag}`);
}

try {
    release(process.argv[2], process.env["RELEASE_DRY_RUN"] === "1");
} catch (error) {
    if (!(error instanceof Refusal)) throw error;
    console.error(`release: ${error.message}`);
    process.exitCode = 1;
}
