const path = require("path");
const express = require("express");
const mongoose = require("mongoose");
const { actions, cornActions, fleeActions, adverbs } = require("./actions.json");
const { lootPool, basics, health, animal } = require("./loot.json");
const { GoogleGenAI } = require("@google/genai");
require("dotenv").config();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

process.on("unhandledRejection", (err) => console.error(err));

const app = express();
app.set("views", path.resolve(__dirname, "templates"));
app.set("view engine", "ejs");
app.use(express.static("public"))

app.use(express.urlencoded({ extended: true }));

mongoose.connect(process.env.MONGO_CONNECTION_STRING, { dbName: "HungerGamesDB" })
const ai = new GoogleGenAI({apiKey: process.env.GEMINI_API_KEY});

const tributeSchema = new mongoose.Schema({
    name: { type: String },
    color: { type: String },
    health: { type: Number, default: 100 },
    aura: { type: Number, default: 100 },
    nextMove: { type: Date, default: Date.now },
    nextLoot: {type: Date, default: Date.now },
    kills: {type: Number, default: 0},
    enterCorn: { type: Boolean },
    attack: { amount: { type: Number, default: 0 }, name: { type: String } },
    defense: { amount: { type: Number, default: 0 }, name: { type: String } },
    mobility: { amount: { type: Number, default: 0 }, name: { type: String } },
    placement: { type: Number }
});

const Tribute = mongoose.model("tributes", tributeSchema);
let hostTributeName = "";

const actionLogs = [];

const cachedSummaries = new Map();

const tributeAlliances = new Map();
const tributeEnemies = new Map();

let startingTime = null;
let gameDurationMs = null;
let startTimer = null;

function scheduleGameStart() {
    const delay = startingTime - (new Date());

    console.log(startingTime + " " + delay);

    clearTimeout(startTimer);
    startTimer = setTimeout(() => {
        gameStarted = true;
        beginHungerGames();
    }, Math.max(0, delay));
}

const coloredName = (t) => `<span style="color: ${t.color}; font-weight: 1000; font-size: 1.3rem">${t.name}</span>`;

let gameStarted = false;
let gameOver = false;
let gameRunning = false;

const router = express.Router();

router.get("/", (req, res) => {
    if(!gameStarted) return res.redirect("/launchRoom")
    if(!gameOver) return res.redirect("/arena")
    res.redirect("/victor")
});  

router.get("/launchRoom", async (req, res) => {
    if (gameStarted) return res.redirect("/arena");
    const tributes = await Tribute.find().lean();
    hostTributeName = hostTributeName || (tributes[0]?.name ?? "");

    res.render("launchRoom", {
        // raw data: the template builds the HTML and escapes it
        tributes: tributes.map(t => ({
            name: t.name,
            color: /^(#[0-9a-f]{3,8}|[a-z]+)$/i.test(t.color) ? t.color : "#b3203a",
        })),
        hostName: hostTributeName,
        canStart: tributes.length !== 0,
        startingTime: startingTime ? startingTime.toLocaleString("en-US") : null,
        startsInMs: startingTime ? Math.max(0, startingTime - new Date()) : null,
    });
});

const tributeColors = {
  "#6e1423": "Garnet",
  "#7b1e3a": "Cranberry",
  "#9e1b24": "Crimson",
  "#a83232": "Sleigh Red",
  "#b8293d": "Holly Berry",
  "#c62f3b": "Red",
  "#e63946": "Candy Cane",
  "#d9534f": "Poinsettia",
  "#e05a47": "Chestnut",
  "#c8551f": "Clementine",
  "#d96b1f": "Orange",
  "#e37c2b": "Spiced Cider",
  "#e3963e": "Caramel",
  "#f4a261": "Marmalade",
  "#b58a0a": "Yellow",
  "#d4a017": "Gold",
  "#c5ab4d": "Starlight",
  "#5c9e1f": "Lime",
  "#6a994e": "Wreath",
  "#52b788": "Mint",
  "#40916c": "Mistletoe",
  "#386641": "Fir",
  "#2d6a4f": "Pine",
  "#287256": "Jingle Green",
  "#1e7a46": "Green",
  "#14532d": "Spruce",
  "#0b6e4f": "Evergreen",
  "#2a9d8f": "Seafoam",
  "#127c86": "Teal",
  "#0096c7": "Frozen Lake",
  "#5bc0eb": "Frost",
  "#4895ef": "Ice",
  "#3a86ff": "Icicle",
  "#2f63c4": "Blue",
  "#0077b6": "Glacier",
  "#6096ba": "Boreal",
  "#457b9d": "Snowdrift",
  "#274c77": "Silent Night",
  "#1d3557": "Winter Night",
  "#1b2a6b": "Midnight",
  "#5a189a": "Royal Velvet",
  "#7a3fa0": "Purple",
  "#9d4edd": "Plum",
  "#b565a7": "Mulled Wine",
  "#c77dff": "Amethyst",
  "#b5446e": "Berry",
  "#c94c7c": "Orchid Frost",
  "#cc4f7c": "Pink",
  "#d85784": "Peppermint",
  "#e56b6f": "Rosehip",
  "#f28482": "Blush",
  "#ff758f": "Sugarplum",
  "#ff8fa3": "Ribbon Pink",
  "#b08968": "Cinnamon",
  "#8b4513": "Gingerbread",
  "#5c3a21": "Hot Cocoa",
  "#8d99ae": "Silver",
  "#6b7885": "Gray",
  "#334155": "Slate",
  "#111111": "Coal"
};

const renderAddTribute = (res, extra = {}) =>
    res.render("addTribute", { colors: tributeColors, error: null, joined: null, ...extra });

router.get("/addTribute", (req, res) => renderAddTribute(res));

router.post("/addTribute", async (req, res) => {
    const { color, enterCorn } = req.body;
    // dashes become spaces (used in URLs); drop characters that break links or HTML
    const name = String(req.body.name ?? "")
        .replaceAll("-", " ")
        .replace(/[<>"`\\\/?#%$]/g, "")
        .trim()
        .slice(0, 30);

    if (!name) return renderAddTribute(res, { error: "Enter a name to join." });
    if (await Tribute.exists({ name })) {
        return renderAddTribute(res, { error: `${name} is already taken. Pick another name.` });
    }

    await Tribute.create({
        name,
        color: Object.hasOwn(tributeColors, color) ? color : "red",
        enterCorn: Boolean(enterCorn),
    });
    if (hostTributeName === "") hostTributeName = name;

    // the page saves the final name in the browser, then goes to "/"
    renderAddTribute(res, { joined: name });
});

router.get("/initGame", (req, res) => res.render("initGame"));

router.post("/initGame", async (req, res) => {
    const { year, month, day, hour, minute, deltaHour, deltaMinute } = req.body;
    const start = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
    const delay = start - Date.now();
    console.log("form:", req.body, "start:", start.toString(), "delay:", delay);

    if (!(delay > 0 && delay < 2147483647)) {
        return res.status(400).send(`Bad start time: ${start.toString()}. <a href="/initGame">Try again</a>`);
    }
    startingTime = start;
    gameDurationMs = ((Number(deltaHour) * 60) + Number(deltaMinute)) * 60 * 1000;
    scheduleGameStart();
    res.redirect("/");
});

app.get('/ping', (req, res) => {
  res.status(200).send('OK');
});

router.get("/begin", (req, res) => {
    gameStarted = true;
    beginHungerGames();
    res.redirect("/");
});

function timeAgo(time) {
    const s = Math.max(0, Math.floor((Date.now() - time) / 1000));
    if (s >= 3600) return `${Math.floor(s / 3600)}h`;
    if (s >= 60) return `${Math.floor(s / 60)}m`;
    return `${s}s`;
}

router.get("/arena", async (req, res) => {
    if (!gameStarted) return res.redirect("/launchRoom");

    const tributes = await Tribute.find().lean();
    const alive = tributes
        .filter(t => t.health > 0)
        .sort((a, b) => b.health - a.health)
        .map(t => ({
            ...t,
            color: /^(#[0-9a-f]{3,8}|[a-z]+)$/i.test(t.color) ? t.color : "#b3203a",
        }));

    // newest first
    const logs = actionLogs.toReversed().map(l => ({
        html: l.log,
        ago: timeAgo(l.time),
        death: l.died || l.killedOther,   // add this
    }));

    const nextMoveMs = !gameOver && alive.length
        ? Math.max(0, Math.min(...alive.map(t => new Date(t.nextMove).getTime())) - Date.now())
        : null;

    res.render("arena", {
        alive,
        total: tributes.length,
        recentLogs: logs.slice(0, 5),
        olderLogs: logs.slice(5),
        gameOver,
        nextMoveMs,
    });
});

const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

const icons = {
    health: svg("M12 21C5 15.5 2 12 2 8a5 5 0 0 1 10-1 5 5 0 0 1 10 1c0 4-3 7.5-10 13z"),
    aura: svg("M12 1l3 8 8 3-8 3-3 8-3-8-8-3 8-3z"),
    attack: svg("M21 3v4L10 18l-4-4L17 3zM5 14l5 5-2 1-1-1-3 3-2-2 3-3-1-1z"),
    shield: svg("M12 2l9 3v6c0 6-4 9.5-9 11-5-1.5-9-5-9-11V5z"),
};

const itemIcon = (item, fallback) => item
    ? `<img src="/pics/${encodeURIComponent(item)}.jpg" alt="${item}" onerror="this.outerHTML='${fallback}'">`
    : fallback;

router.get("/tribute/:name", async (req, res) => {
    const name = req.params.name.replaceAll("-", " ");
    const me = await Tribute.findOne({ name }).lean();
    if (!me) return res.redirect("/");

    const tag = (value, icon, label, color, sign = "") => {
        if (!(value > 0)) return "";
        const text = `${label}: ${Math.round(value)}`;
        return ` <span class="stat" style="color: ${color}" title="${text}" aria-label="${text}">${icon}${sign}${Math.round(value)}</span>`;
    };


    const statTags = (l) => {
        if (!l.name) return "";
        const mine = l.name === name;
        const attacked = l.baseDamage > 0;
        let out = "";

        // damage from one tribute to another: base + weapon - shield
        if (attacked && (mine || l.defenderName === name)) {
            out += tag(l.baseDamage, icons.attack, "Base attack", l.userColor)
                + tag(l.extraDamageDealt, itemIcon(l.attackName, "⚔️"), "Weapon bonus", l.userColor, "+")
                + tag(l.blocked, itemIcon(l.defenseName, "🛡️"), "Blocked", l.defenderColor, "−");
        }

        if (mine) {
            // damage that isn't from attacking someone (falls, bears, cornucopia)
            const selfBlocked = attacked ? 0 : (l.blocked ?? 0);

            out += tag(l.healthGain, icons.health, "Health gained", l.userColor, "+")
                + tag((l.healthLoss ?? 0) + selfBlocked, icons.health, "Damage taken", l.userColor, "−")
                + tag(selfBlocked, itemIcon(l.defenseName, "🛡️"), "Blocked", l.userColor, "+")
                + tag(l.auraGain, icons.aura, "Aura gained", l.userColor, "+")
                + tag(l.auraLoss, icons.aura, "Aura lost", l.userColor, "−")
                + tag(l.healthGiven, icons.health, "Health given", l.otherColor, "+")
                + tag(l.auraGiven, icons.aura, "Aura given", l.otherColor, "+")
                + tag(l.auraLossDealt, icons.aura, "Aura taken", l.otherColor, "−");

            if (l.mobilityName) {
                out += ` <span class="stat" style="color: ${l.userColor}" title="Mobility: ${l.mobilityName}">${itemIcon(l.mobilityName, "👟")}</span>`;
            }
        } else {
            out += tag(l.healthGiven, icons.health, "Health gained", l.otherColor, "+")
                + tag(l.auraGiven, icons.aura, "Aura gained", l.otherColor, "+")
                + tag(l.auraLossDealt, icons.aura, "Aura lost", l.otherColor, "−");
        }

        return out;
    };

    // newest first
    const myLogs = actionLogs.toReversed()
        .filter(l => l.log.includes(`>${name}</span>`))
        .map(l => ({
            html: l.log + statTags(l),
            ago: timeAgo(l.time),
            death: l.died || l.killedOther,   // add this
        }));

    let summary = cachedSummaries.get(name) ?? null;
    if (!summary && gameOver) {
        const total = await Tribute.countDocuments();
        const placing = me.placement ? `${name} finished in place ${me.placement} out of ${total}. Mention this in the summary.` : "";
        const prompt = `Generate a story of the following Christmas Hunger Games Tribute: ${name}.
        Each of the following logs is an individual event that happened in the games that ${name}
        was apart of. These logs are chronologically in order and the order of these logs should match in your story.
        Your job is to generate a composed story of these events into a category of small chapter highlights.
        Only use text formatting for the users colors, boldness on the names, <em> tags, <b> tags, <ul> and <li> tags, 
        and the <h3> tag for the heading of each chapter. Each chapter should be split by key events that the tribute did, if necessary.
        Key moments could be when the tribute kills someone, or multiple at a time, gets saved, makes an allience,
        just try to group key actions together chronologically and return the valid html with respective colors to each name as given in the logs.
        Here are all of the logs for ${name}: ${actionLogs.filter(l => l.log.includes(`>${name}</span>`)).map(l => l.log).join("\n\n")}
        For extra context, here are the logs for the entire game of all tributes. You do not need to include all of these logs in the story, 
        but if something key is missing from the users logs that is included here, make sure to include it in the story: ${actionLogs.map(l => l.log).join("\n\n")}
        At the end of your story, include an extra section of interesting stats for the tribute with around 3 unique stats, title it Summary and Tribute Statistics with the <h3> tags
        only use the <li><ul> tags here. Here is some more context for this section: ${placing}`
        try {
            summary = (await ai.interactions.create({
                model: "gemini-3.5-flash-lite",
                input: prompt,
            })).output_text.replace(/```(html)?/g, "");
            cachedSummaries.set(name, summary);
        } catch (err) {
            console.error(err); // the page still loads; it retries next visit
        }
    }

    const playing = gameStarted && !gameOver && me.health > 0;
    const msUntil = (date) => Math.max(0, new Date(date) - Date.now());
    const nextMoveMs = msUntil(me.nextMove);
    const nextGiftMs = msUntil(me.nextLoot);

    res.render("tribute", {
        me,
        icons,
        color: /^(#[0-9a-f]{3,8}|[a-z]+)$/i.test(me.color) ? me.color : "#b3203a",
        items: [
            { type: "attack", label: "Weapon", ...me.attack },
            { type: "defense", label: "Defense", ...me.defense },
            { type: "mobility", label: "Mobility", ...me.mobility },
        ],
        allies: (tributeAlliances.get(name) ?? []).join(", "),
        enemies: (tributeEnemies.get(name) ?? []).join(", "),
        recentLogs: myLogs.slice(0, 3),
        olderLogs: myLogs.slice(3),
        playing,
        canSendGift: playing && msUntil(me.nextLoot) === 0,
        nextMoveMs,
        nextGiftMs,
        // reload at the next move, or sooner if a gift unlocks first
        nextRefresh: playing ? Math.max(1000, Math.min(nextMoveMs, nextGiftMs || Infinity)) : null,
        summary,
    });
});

router.get("/sendGift/:name", async (req, res) => {
    const name = req.params.name.replaceAll("-", " ");
    const tributes = await Tribute.find().lean();
    const me = tributes.filter(t => t.name === name)[0];
    if (!gameStarted || gameOver || !me || me.health <= 0 || me.nextLoot > new Date()) {
        return res.redirect(`/tribute/${name.replaceAll(" ", "-")}`);
    }
    const loot = await retrieveRandomLoot(me);
    const logLoot = lootPool.find(l => l.name === loot)?.logName ?? "some gingerbread";
    await offsetNextGift(me);
    actionLogs.push({log: `${coloredName(me)} recieved ${logLoot}`, time: new Date()})
    res.redirect(`/tribute/${name.replaceAll(" ", "-")}`)
});

router.get("/sendHealth/:name", async (req, res) => {
    const name = req.params.name.replaceAll("-", " ");
    const tributes = await Tribute.find().lean();
    const me = tributes.filter(t => t.name === name)[0]
    if (!gameStarted || gameOver || !me || me.health <= 0 || me.nextLoot > new Date()) {
        return res.redirect(`/tribute/${name.replaceAll(" ", "-")}`);
    }
    const newHealth = clamp(me.health + addNoise(15))
    await Tribute.findByIdAndUpdate(me._id, {
        health: newHealth
    });
    await offsetNextGift(me);
    const heal = health[Math.floor(Math.random() * health.length)].logName
    actionLogs.push({log: `${coloredName(me)} recieved some ${heal} to heal`, time: new Date()})
    res.redirect(`/tribute/${name.replaceAll(" ", "-")}`)
});

router.get("/removeTribute/:name", async (req, res) => {
    const { name } = req.params;
    await Tribute.deleteOne({name: name});
    const tributes = await Tribute.find().lean();
    hostTributeName = tributes[0]?.name ?? "";
    res.redirect("/");
});

router.get("/victor", async (req, res) => {
    if (!gameOver) return res.redirect("/");

    const tributes = (await Tribute.find().lean()).map(t => ({
        ...t,
        color: /^(#[0-9a-f]{3,8}|[a-z]+)$/i.test(t.color) ? t.color : "#b3203a",
        link: "/tribute/" + encodeURIComponent(t.name.replaceAll(" ", "-")),
    }));
    const victor = tributes.find(t => t.health > 0) ?? null;

    res.render("victor", {
        victor,
        others: tributes.filter(t => t !== victor).sort((a, b) => (a.placement ?? Infinity) - (b.placement ?? Infinity)),
    });
});

router.get("/reset", async (req, res) => {
    await Tribute.updateMany({}, { 
        health: 100, 
        aura: 100, 
        nextMove: new Date(), 
        kills: 0,
        attack: {amount: 0, name: null}, 
        defense: {amount: 0, name: null}, 
        mobility: {amount: 0, name: null},
        placement: null,
    });
    actionLogs.length = 0;
    gameStarted = false;
    gameOver = false;
    cachedSummaries.clear();
    startingTime = null;
    gameDurationMs = null;
    gameRunning = false;
    tributeAlliances.clear();
    tributeEnemies.clear();
    clearTimeout(startTimer);
    res.redirect("/");
})

router.get("/resetAll", async (req, res) => {
    await Tribute.deleteMany({});
    hostTributeName = "";
    actionLogs.length = 0;
    gameStarted = false;
    gameOver = false;
    cachedSummaries.clear();
    startingTime = null;
    gameDurationMs = null;
    gameRunning = false;
    tributeAlliances.clear();
    tributeEnemies.clear();
    clearTimeout(startTimer);
    res.redirect("/");
})

// Replace your existing router.get("/overview", ...) with this.
router.get("/overview", async (req, res) => {
    const tributes = (await Tribute.find().lean()).map(t => ({
        ...t,
        color: /^(#[0-9a-f]{3,8}|[a-z]+)$/i.test(t.color) ? t.color : "#b3203a",
    }));
    const alive = tributes.filter(t => t.health > 0);
    const dead = tributes.filter(t => t.health <= 0);

    const moves = {};
    actionLogs.forEach(l => { if (l.name) moves[l.name] = (moves[l.name] ?? 0) + 1; });

    const top = (list, value, ascending = false) => list
        .map(t => ({ name: t.name, color: t.color, value: value(t) }))
        .sort((a, b) => ascending ? a.value - b.value : b.value - a.value)
        .slice(0, 3);

    const boards = [
        { title: "Healthiest", rows: top(alive, t => t.health) },
        { title: "In Danger", rows: top(alive, t => t.health, true) },
        { title: "Most Active", rows: top(tributes, t => moves[t.name] ?? 0).filter(r => r.value) },
        { title: "Top Hunters", rows: top(tributes, t => t.kills).filter(r => r.value) },
        { title: "Most Aura", rows: top(alive, t => t.aura) },
        {
            title: "Recently Fallen",
            rows: top(dead, t => t.placement ?? 999, true)
                .map(r => ({ ...r, value: r.value === 999 ? "" : "#" + r.value })),
        },
    ];

    // clock: counts down before the game, up during it, and stops at the end
    let clock = { label: "Starting soon", ms: 0, direction: 0 };
    if (!gameStarted && startingTime) {
        clock = { label: "Starts in", ms: Math.max(0, startingTime - Date.now()), direction: -1 };
    } else if (gameStarted && startingTime) {
        const end = gameOver ? actionLogs.at(-1)?.time ?? new Date() : new Date();
        clock = { label: "Time elapsed", ms: end - startingTime, direction: gameOver ? 0 : 1 };
    }

    res.render("overview", {
        boards,
        clock,
        aliveCount: alive.length,
        deadCount: dead.length,
        total: tributes.length,
        victor: gameOver ? alive[0] ?? null : null,
        logs: actionLogs.slice(-10).reverse().map(l => ({
            html: l.log,
            ago: timeAgo(l.time),
            death: Boolean(l.died || l.killedOther),
        })),
        nextMoveMs: gameStarted && !gameOver && alive.length
            ? Math.max(0, Math.min(...alive.map(t => new Date(t.nextMove).getTime())) - Date.now())
            : null,
    });
});

app.use("/", router);
app.listen(7003);
process.stdin.setEncoding("utf8");

const prompt = "Stop to shut down the server: "
process.stdout.write(prompt);

process.stdin.on("readable", () => {
    const dataInput = process.stdin.read();

    if (dataInput === null) 
        return;

    const [action, x, y, z] = dataInput.trim().split("-");

    if (action === "stop") {
        process.stdout.write("Shutting down the server");
        process.exit(0);
    }
    if (action === "test") {
        gameStarted = true;
        beginHungerGames();
    }
    if (action === "add") {
        Tribute.create({ name: x, color: z });
    }

    process.stdout.write(prompt);
    process.stdin.resume();
});

function addNoise (value, radius = value / 5) { return value + Math.floor(Math.random() * (radius * 2 + 1)) - Math.floor(radius) }
function clamp (value, min = 0, max = 100) { return Math.min(Math.max(value, min), max) }

async function offsetAllGifts(tributes) {
    for(let i = 0; i < tributes.length; i++){
        await offsetNextGift(tributes[i]);
    }
}

async function offsetNextGift(tribute) {
    const baseOffset = addNoise(gameDurationMs / 11)
    const auraMult = 2 * Math.pow(0.5, tribute.aura / 100);
    const offsetMs = baseOffset * auraMult;
    const nextLoot = new Date(Date.now() + offsetMs);
    await Tribute.findByIdAndUpdate(tribute._id, {
        nextLoot: nextLoot
    });
    return nextLoot;
}

async function retrieveRandomLoot(tribute) {
    let typeOptions = [];
    if(!tribute.attack.amount) typeOptions.push("attack")
    if(!tribute.defense.amount) typeOptions.push("defense")
    if(!tribute.mobility.amount) typeOptions.push("mobility")
    typeOptions = typeOptions.length === 0 ? ["attack", "defense", "mobility"] : typeOptions
    const type = typeOptions[Math.floor(Math.random() * typeOptions.length)]
    return (await retrieveLootFromType(tribute, type));
}

async function retrieveLootFromType(tribute, type) {
    let randLoot = null;
    if (type === "attack"){
        const attackLoot = lootPool.filter(l => l.attack && l.attack > tribute.attack.amount);
        if(attackLoot.length === 0) return;
        randLoot = attackLoot[Math.floor(Math.random() * attackLoot.length)];
        await Tribute.findByIdAndUpdate(tribute._id, {
            attack: { amount: randLoot.attack, name: randLoot.name }
        });
    }
    if (type === "defense"){
        const defenseLoot = lootPool.filter(l => l.defense && l.defense > tribute.defense.amount);
        if(defenseLoot.length === 0) return;
        randLoot = defenseLoot[Math.floor(Math.random() * defenseLoot.length)];
        await Tribute.findByIdAndUpdate(tribute._id, {
            defense: { amount: randLoot.defense, name: randLoot.name }
        });
    }
    if (type === "mobility"){
        const mobilityLoot = lootPool.filter(l => l.mobility && l.mobility > tribute.mobility.amount);
        if(mobilityLoot.length === 0) return;
        randLoot = mobilityLoot[Math.floor(Math.random() * mobilityLoot.length)];
        await Tribute.findByIdAndUpdate(tribute._id, {
            mobility: { amount: randLoot.mobility, name: randLoot.name }
        });
    }
    return randLoot.name;
}


async function retrieveLootFromBody(tribute, fallen){
    if(fallen.attack.amount > tribute.attack.amount){
        await Tribute.findByIdAndUpdate(tribute._id, {
            attack: { amount: fallen.attack.amount, name: fallen.attack.name }
        });
    }
    if(fallen.defense.amount > tribute.defense.amount){
        await Tribute.findByIdAndUpdate(tribute._id, {
            defense: { amount: fallen.defense.amount, name: fallen.defense.name }
        });
    }
    if(fallen.mobility.amount > tribute.mobility.amount){
        await Tribute.findByIdAndUpdate(tribute._id, {
            mobility: { amount: fallen.mobility.amount, name: fallen.mobility.name }
        });
    }
    await Tribute.findByIdAndUpdate(tribute._id, {
        kills: tribute.kills + 1,
        aura: tribute.aura + addNoise(15)
    });
}

function itemText(tribute, type) {
    const item = lootPool.find(l => l.name === tribute[type]?.name);
    if (item) return item.logName;
    if (type === "attack") return basics[Math.floor(Math.random() * basics.length)].logName;
    return type === "defense" ? "their bare hands" : "their own two feet";
}

const fillItems = (text, user, defender) => text
    .replaceAll("[attack]", itemText(user, "attack"))
    .replaceAll("[weapon]", itemText(user, "attack"))
    .replaceAll("[defense]", itemText(defender, "defense"))
    .replaceAll("[mobility]", itemText(user, "mobility"));

async function beginHungerGames() {

    if (gameRunning) return;
    gameRunning = true;
    startingTime = new Date();
    gameDurationMs ??= 10 * 60 * 1000;

    async function recordPlacements(dead) {
        const aliveCount = await Tribute.countDocuments({ health: { $gt: 0 } });
        for (let i = 0; i < dead.length; i++) {
            await Tribute.findByIdAndUpdate(dead[i]._id, { placement: aliveCount + dead.length - i });
        }
    }

    const getAliveTributes = async () => {
        const tributes = await Tribute.find().lean();
        return tributes.filter(t => t.health > 0);
    }
    const findAvailableTribute = async (tributes) => {
        const availableTributes = tributes.filter(t => new Date(t.nextMove) < new Date() );
        if (availableTributes.length === 0) return null;
        return availableTributes[Math.floor(Math.random() * availableTributes.length)]
    }

    const updateTribute = async (tribute) => {
        await Tribute.findByIdAndUpdate(tribute._id, {
            health: tribute.health,
            aura: tribute.aura,
            nextMove: tribute.nextMove,
        });
    }

    const addAlly = (tribute, other) => {
        if(tribute.name === other.name) return;
        const allies = tributeAlliances.get(tribute.name) ?? [];
        const enemies = tributeEnemies.get(tribute.name) ?? [];
        if(allies.includes(other.name)) return;
        if(enemies.includes(other.name)) return;

        tributeAlliances.set(tribute.name, [...allies, other.name]);

        addAlly(other, tribute);
        allies.forEach(a => {
            addAlly({ name: a }, other);
        });
    }

    const addEnemy = (tribute, other) => {
        if(tribute.name === other.name) return;
        const enemies = tributeEnemies.get(tribute.name) ?? [];
        const allies = tributeAlliances.get(tribute.name) ?? [];
        if(enemies.includes(other.name)) return;
        if(allies.includes(other.name)) return;

        tributeEnemies.set(tribute.name, [...enemies, other.name]);

        addEnemy(other, tribute);
        allies.forEach(a => {
            addEnemy({name:a}, other);
        });
    }

    const pickAction = (tribute, tributes) => {
        let myAction = null;
        let randOther = null;

        const removedHealIfFull = tribute.health === 100 
            ? actions.filter(action => {
                const helpedSelf = (action.healthAff ?? 0) > 0;
                return !helpedSelf;
            }) : actions

        const selfishActions = removedHealIfFull.filter(action => {
            const helpedOtherAura = (action.othAuraAff ?? 0) > 0;
            const helpedOtherHealth = (action.othHealthAff ?? 0) > 0;
            return !helpedOtherAura && !helpedOtherHealth;
        })

        const attackActions = removedHealIfFull.filter(action => {
            const hurtOther = (action.othHealthAff ?? 0) < 0;
            return hurtOther;
        })

        const biasToAttack = tribute.health / 200;
        const biasToBeSelfish = 1 / (tributes.length - 1);

        if(Math.random() < biasToAttack){
            myAction = attackActions[Math.floor(Math.random() * attackActions.length)]
        }
        else if(Math.random() < biasToBeSelfish){
            myAction = selfishActions[Math.floor(Math.random() * selfishActions.length)]
        }
        else {
            myAction = removedHealIfFull[Math.floor(Math.random() * removedHealIfFull.length)]
        }

        const isHelpingOther = ((myAction.othAuraAff ?? 0) > 0) || ((myAction.othHealthAff ?? 0) > 0);
        const isAttackingOther = ((myAction.othAuraAff ?? 0) < 0) || ((myAction.othHealthAff ?? 0) < 0);

        const allies = tributes.filter(t => tributeAlliances.get(tribute.name)?.includes(t.name) ?? false);
        const enemies = tributes.filter(t => tributeEnemies.get(tribute.name)?.includes(t.name) ?? false);
        const otherPool = tributes.filter(t => t.name !== tribute.name && !allies.includes(t) && !enemies.includes(t));
        const pureOther = tributes.filter(t => t.name !== tribute.name);

        //always a smaller chance tribute denies allies/enemies
        if (otherPool.length !== 0 && (Math.random() < 0.2 || (isAttackingOther && enemies.length === 0) || (isHelpingOther && allies.length === 0))){
            randOther = otherPool[Math.floor(Math.random() * otherPool.length)];
            if(isAttackingOther) addEnemy(tribute, randOther);
            if(isHelpingOther) addAlly(tribute, randOther)
        }
        else if(isAttackingOther && enemies.length !== 0){
            randOther = enemies[Math.floor(Math.random() * enemies.length)];
            addEnemy(tribute, randOther);
        }
        else if(isHelpingOther && allies.length !== 0){
            randOther = allies[Math.floor(Math.random() * allies.length)];
            addAlly(tribute, randOther);
        }
        else if(isAttackingOther){
            randOther = pureOther[Math.floor(Math.random() * pureOther.length)];
            addEnemy(tribute, randOther);
        }
        else if(isHelpingOther){
            randOther = pureOther[Math.floor(Math.random() * pureOther.length)];
            addAlly(tribute, randOther);
        }
        else{
            randOther = pureOther[Math.floor(Math.random() * pureOther.length)];
        }

        return {myAction: myAction, randOther: randOther}
    }

    let logsOverdue = 0;
    const getNextMoveOffsetMs = (timeLeftMs, totalTributes, mult) => {
        const estCyclesLeft = totalTributes + 10
        const averageTimeBetweenMovesMs = gameDurationMs / estCyclesLeft;
        if(timeLeftMs < 0) {
            logsOverdue++;
            const overdueDivisor = 2 * (2 * logsOverdue)
            return addNoise(averageTimeBetweenMovesMs / overdueDivisor, averageTimeBetweenMovesMs / (overdueDivisor + 1))
        }
        const percentToGo = timeLeftMs/gameDurationMs;
        const overTimeMult = (1.5) * percentToGo + 0.5
        const baseOffset = averageTimeBetweenMovesMs * overTimeMult * mult;
        return addNoise(baseOffset, baseOffset * 0.8)
    }
    
    const originalTributes = await Tribute.find().lean();

    const resultOfAction = (tribute, tributes) => {
        if (tribute.health === 0 || tributes.length <= 1) return null;

        const { myAction, randOther } = pickAction(tribute, tributes);
        const damagesOther = (myAction.othHealthAff ?? 0) < 0;
        const healthRoll = myAction.healthAff ? addNoise(myAction.healthAff) : 0;
        const otherRoll = damagesOther ? addNoise(myAction.othHealthAff) : (myAction.othHealthAff ?? 0);

        // whoever is taking the damage is the one who can block it
        const defender = damagesOther ? randOther : tribute;
        const bonus = myAction.attack && damagesOther ? (tribute.attack.amount ?? 0) : 0;
        const incoming = damagesOther ? bonus - otherRoll : -healthRoll;
        const blocked = myAction.defense
            ? Math.max(0, Math.min(defender.defense.amount ?? 0, incoming))
            : 0;

        const healthAff = damagesOther ? healthRoll : healthRoll + blocked;
        const othHealthAff = damagesOther ? Math.min(0, otherRoll - bonus + blocked) : otherRoll;
        const auraAff = myAction.auraAff ? addNoise(myAction.auraAff) : 0;
        const othAuraAff = myAction.othAuraAff ? addNoise(myAction.othAuraAff) : 0;

        const speedMult = (100 - (tribute.mobility.amount ?? 0)) / 100;
        const offset = getNextMoveOffsetMs((startingTime - Date.now()) + gameDurationMs, originalTributes.length, speedMult);

        const newMe = {
            ...tribute,
            health: clamp(tribute.health + healthAff),
            aura: tribute.aura + auraAff,
            nextMove: new Date(Date.now() + offset),
        };
        const newOther = (myAction.othAuraAff || myAction.othHealthAff)
            ? { ...randOther, health: clamp(randOther.health + othHealthAff), aura: randOther.aura + othAuraAff }
            : null;

        return {
            updatedTributeData: newMe,
            updatedOtherData: newOther,
            defender,
            affects: {
                healthAff, auraAff, othHealthAff, othAuraAff, bonus, blocked,
                actionDesc: myAction.desc,
                defenderName: defender.name,
                attackName: myAction.attack ? tribute.attack.name : null,
                defenseName: myAction.defense ? defender.defense.name : null,
                mobilityName: myAction.mobility ? tribute.mobility.name : null,
            },
        };
    };
    let nextMove = new Date();

    const handleFirstCycle = async () => {
        const tributes = await Tribute.find().lean()
        const cornTributes = tributes.filter(t => t.enterCorn);
        const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

        const duration = 50000 + Math.random() * 20000;
        const start = Date.now();
        const end = start + duration;

        const schedule = tributes
            .map(tribute => ({ tribute, time: start + Math.random() * duration }))
            .sort((a, b) => a.time - b.time);

        await Promise.all(schedule.map(({ tribute, time }) =>
            Tribute.findByIdAndUpdate(tribute._id, { nextMove: new Date(time) })
        ));

        for (const { tribute, time } of schedule) {
            await sleep(time - Date.now());

            let action = fleeActions[Math.floor(Math.random() * fleeActions.length)];
            let item = "";
            let other = null;

            if (tribute.enterCorn) {
                const others = cornTributes.filter(t => t.name !== tribute.name);
                action = pick(others.length ? cornActions : cornActions.filter(a => !a.desc.includes("[other]")));
                if (action.gotItem) item = await retrieveRandomLoot(tribute);
                if (action.desc.includes("[other]")) {
                    other = pick(others);
                    addEnemy(tribute, other);
                }
            }

            // reload so a newly found item is included
            const me = await Tribute.findById(tribute._id).lean();
            const roll = action.healthAff ? addNoise(action.healthAff) : 0;
            const blocked = action.defense ? Math.max(0, Math.min(me.defense.amount ?? 0, -roll)) : 0;
            const healthAff = roll + blocked;

            const offset = getNextMoveOffsetMs((startingTime - end) + gameDurationMs, originalTributes.length, 1);
            await updateTribute({ ...me, health: clamp(me.health + healthAff), nextMove: new Date(end + offset) });

            actionLogs.push({
                name: me.name,
                log: fillItems(action.desc, me, me)
                    .replaceAll("[user]", coloredName(me))
                    .replaceAll("[other]", other ? coloredName(other) : "")
                    .replaceAll("[item]", lootPool.find(l => l.name === item)?.logName ?? "nothing useful")
                    .replaceAll("[health]", health[Math.floor(Math.random() * health.length)].logName)
                    .replaceAll("[animal]", animal[Math.floor(Math.random() * animal.length)].logName)
                    .replaceAll("[adverb]", adverbs[Math.floor(Math.random() * 3 * adverbs.length)] ?? ""),
                time: new Date(),
                healthGain: Math.max(0, healthAff),
                healthLoss: Math.max(0, -healthAff),
                blocked,
                defenderName: me.name,
                attackName: action.attack ? me.attack.name : null,
                defenseName: action.defense ? me.defense.name : null,
                mobilityName: action.mobility ? me.mobility.name : null,
                userColor: me.color,
                defenderColor: me.color,
            });
        }

        await sleep(end - Date.now());
    };

    await offsetAllGifts(originalTributes);
    await handleFirstCycle();

    for(let i=0; ;i++) {
        await sleep(nextMove - new Date());

        const aliveTributes = await getAliveTributes();
        if(aliveTributes.length <= 1) break;
        nextMove = aliveTributes.sort((t1, t2) => t1.nextMove - t2.nextMove)[0].nextMove;

        const nextTribute = await findAvailableTribute(aliveTributes);
        if (!nextTribute) continue;

        const results = resultOfAction(nextTribute, aliveTributes);
        if(!results) continue;
        const {updatedTributeData, updatedOtherData, defender, affects} = results;
        if (aliveTributes.length === 2 && updatedTributeData.health === 0 && updatedOtherData?.health === 0) updatedTributeData.health = 1;
        await updateTribute(updatedTributeData);
        if (updatedOtherData) await updateTribute(updatedOtherData);

        const died = updatedTributeData.health === 0
        const killedOther = updatedOtherData && updatedOtherData.health === 0

        const dead = [];
        if (killedOther) dead.push(updatedOtherData);
        if (died) dead.push(updatedTributeData);
        if (dead.length) await recordPlacements(dead);

        if(killedOther){
            await retrieveLootFromBody(updatedTributeData, updatedOtherData);
        }

        actionLogs.push({
            name: updatedTributeData.name,
            log: fillItems(affects.actionDesc, updatedTributeData, defender)
                .replaceAll("[user]", coloredName(updatedTributeData))
                .replaceAll("[other]", updatedOtherData ? coloredName(updatedOtherData) : "")
                .replaceAll("[health]", health[Math.floor(Math.random() * health.length)].logName)
                .replaceAll("[animal]", animal[Math.floor(Math.random() * animal.length)].logName)
                .replaceAll("[adverb]", adverbs[Math.floor(Math.random() * 3 * adverbs.length)] ?? "")
                + (died ? `, <span style="color: darkred">causing ${coloredName(updatedTributeData)} to die.</span>` : "")
                + (killedOther ? `, <span style="color: darkred">killing ${coloredName(updatedOtherData)}</span>` : ""),
            time: new Date(),
            healthGain: Math.max(0, affects.healthAff),
            healthLoss: Math.max(0, -affects.healthAff),
            auraGain: Math.max(0, affects.auraAff),
            auraLoss: Math.max(0, -affects.auraAff),
            damageDealt: Math.max(0, -affects.othHealthAff),
            healthGiven: Math.max(0, affects.othHealthAff),
            auraLossDealt: Math.max(0, -affects.othAuraAff),
            auraGiven: Math.max(0, affects.othAuraAff),
            extraDamageDealt: affects.bonus,
            blocked: affects.blocked,
            defenderName: affects.defenderName,
            attackName: affects.attackName,
            defenseName: affects.defenseName,
            mobilityName: affects.mobilityName,
            userColor: updatedTributeData.color,
            otherColor: updatedOtherData?.color,
            defenderColor: defender.color,
            baseDamage: defender.name !== updatedTributeData.name
                ? Math.max(0, -affects.othHealthAff + affects.blocked - affects.bonus)
                : 0,
            died,
            killedOther,
        });
    }

    gameRunning = false;
    const winner = (await getAliveTributes())[0]
    await Tribute.findByIdAndUpdate(winner._id, { placement: 1 });
    actionLogs.push({log: `<span style="color: #6b9b7b">The victor of the hunger games is: ${coloredName(winner)}</span>`, time: new Date()});
    gameOver = true;
} 
