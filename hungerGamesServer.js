const path = require("path");
const express = require("express");
const mongoose = require("mongoose");
const actions = require("./actions.json");
const { GoogleGenAI } = require("@google/genai");
require("dotenv").config();

const app = express();
app.set("views", path.resolve(__dirname, "templates"));
app.set("view engine", "ejs");
app.use(express.static("public"))

app.use(express.urlencoded({ extended: true }));

mongoose.connect(process.env.MONGO_CONNECTION_STRING, { dbName: "HungerGamesDB" })
const ai = new GoogleGenAI({apiKey: process.env.GEMINI_API_KEY});

const tributeSchema = new mongoose.Schema({
    name: { type: String },
    weapon: {type: String },
    color: { type: String },
    health: { type: Number, default: 100 },
    aura: { type: Number, default: 100 },
    nextMove: { type: Date, default: Date.now },
});

const Tribute = mongoose.model("tributes", tributeSchema);

const actionLogs = [];

const cachedSummaries = new Map();

let gameStarted = false;
let gameOver = false;

const router = express.Router();

router.get("/", (req, res) => {
    if(!gameStarted) return res.redirect("/launchRoom")
    if(!gameOver) return res.redirect("/arena")
    res.redirect("/victor")
});  

router.get("/launchRoom", async (req, res) => {
    if(gameStarted) return res.redirect("/arena")
    const tributes = await Tribute.find().lean();
    res.render("launchRoom", {
        tributes: tributes.map(t => t.name).join("<br>")
    })
});  

router.get("/addTribute", (req, res) => res.render("addTribute"));

router.post("/addTribute", async (req, res) => {
    const { name, weapon, color } = req.body;
    await Tribute.create({ name: name, weapon: weapon, color: color });
    res.redirect("/");
});

router.get("/begin", (req, res) => {
    gameStarted = true;
    beginHungerGames();
    res.redirect("/");
});

router.get("/arena", async (req, res) => {
    const logs = actionLogs.toReversed().map(l => `<p>${l.log} <span style="color: gray">(${Math.floor((new Date() - l.time)/1000)}s ago)</span></p>`).join("");
    const tributes = await Tribute.find().lean();
    const sorted = tributes.filter(t => t.health > 0).sort((t1, t2) => t2.health - t1.health);
    const tableData = sorted.map(a => `<tr><td>${a.name}</td><td>${a.health}</td><td>${a.aura}</td></tr>`).join("");
    const table = `<table border="1"><thead><tr><th>Name</th><th>Health</th><th>Aura</th></tr></thead><tbody>${tableData}</tbody></table>`
    
    const nextMove = tributes.filter(t => t.health > 0).sort((t1, t2) => t1.nextMove - t2.nextMove)[0].nextMove - new Date();

    res.render("arena", {
        logs: logs,
        tributes: table,
        nextRefresh: gameOver || !gameStarted ? "null" : Math.max(0, nextMove)
    })
})

router.get("/tribute/:name", async (req, res) => {
    const name = req.params.name.replaceAll("-", " ");

    const tributes = await Tribute.find().lean();
    const {health, aura, nextMove} = tributes.filter(t => t.name === name)[0]
    const myLogs = actionLogs.toReversed().filter(l => l.log.includes(name)).map(l => `<p>${l.log} <span style="color: gray">(${Math.floor((new Date() - l.time)/1000)}s ago)</span></p>`).join("");

    const tableData = `<tr><td>${health}</td><td>${aura}</td></tr>`
    const table = `<table border="1"><thead><tr><th>Health</th><th>Aura</th></tr></thead><tbody>${tableData}</tbody></table>`

    const prompt = `Generate a summary of the following hunger games tribute: ${name}.
    Each of the following logs is an individual event that happened in the games that ${name}
    was apart of. These logs are chronologically in order and the order of these logs should match in your story.
    Your job is to generate a composed summary of these events in about a paragraph.
    Do not use any sort of text formatting except for the users colors,
    just return the valid html with respective colors to each name as given in the logs.
    Here are all of the logs for ${name}: ${actionLogs.filter(l => l.log.includes(name)).map(l => l.log).join("\n\n")}`
    
    const summary = health && !gameOver ? null : cachedSummaries.get(name) ?? (await ai.interactions.create({
        model: "gemini-3.5-flash-lite",
        input: prompt,
    })).output_text;

    if (!cachedSummaries.get(name) && summary) cachedSummaries.set(name, summary);

    res.render("tribute", {
        name: name,
        table: table,
        aura: aura,
        logs: myLogs,
        nextRefresh: !health || gameOver || !gameStarted ? "null" : Math.max(0, nextMove - new Date()),
        summary: summary ?? "Tribute is still alive"
    });
});

router.get("/removeTribute/:name", async (req, res) => {
    const { name } = req.params;
    await Tribute.deleteOne({name: name});
    res.redirect("/");
});


router.get("/victor", async (req, res) => {
    const tributes = await Tribute.find().lean();
    const links = tributes.map(t => 
        `<a href="/tribute/${t.name.replaceAll(" ", "-")}">View ${t.name}'s game</a>`
    ).join("<br>");
    res.render("victor", {
        victor: tributes.filter(t => t.health > 0)[0].name,
        links: links
    })
})

router.get("/reset", async (req, res) => {
    await Tribute.updateMany({}, { health: 100, aura: 100, nextMove: new Date() });
    actionLogs.length = 0;
    gameStarted = false;
    gameOver = false;
    cachedSummaries.clear();
    res.redirect("/");
})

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
        beginHungerGames();
    }
    if (action === "add") {
        Tribute.create({ name: x, weapon: y, color: z });
    }

    process.stdout.write(prompt);
    process.stdin.resume();
});

async function beginHungerGames() {

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

    const pickAction = (tribute, tributes) => {
        const selfishBias = (tributes.filter(p => p.health !== 0).length - 2) / tributes.length
        const aggroBias = (tribute.health - 50) / 50
        const filteredOptions = Math.random() > selfishBias ? actions.filter(a => !a.othAuraAff || !a.othHealthAff || a.othAuraAff < 0 || a.othHealthAff < 0) : actions;
        if(Math.random() < aggroBias){
            const nonHealOptions = filteredOptions.filter(a => !a.healthAff || a.healthAff < 0);
            const attackOptions = filteredOptions.filter(a => a.othHealthAff && a.othHealthAff < 0)
            if(Math.random() < 0.5 || Math.random() > selfishBias){
                return attackOptions[Math.floor(Math.random() * attackOptions.length)]
            }
            return nonHealOptions[Math.floor(Math.random() * nonHealOptions.length)]
        }
        return filteredOptions[Math.floor(Math.random() * filteredOptions.length)];
    }

    const pickOtherPlayer = (tribute, tributes, isSkewed) => {
        const otherUsersSorted = tributes.sort((a, b) => Math.random()).filter(p => p._id !== tribute._id && p.health !== 0).sort((p1, p2) => p1.aura - p2.aura);
        const skewedIdx = Math.floor(Math.pow(Math.random(), isSkewed ? 2 : 1) * otherUsersSorted.length);
        return otherUsersSorted[skewedIdx];
    }

    const clamp = (value, min = 0, max = 100) => Math.min(Math.max(value, min), max);
    const addNoise = (value, radius = value / 5) => value + Math.floor(Math.random() * (radius * 2 + 1)) - Math.floor(radius)
    const extraDamage = (aura) => aura < 100 ? 0 : Math.floor((aura - 100) / 10);

    const resultOfAction = (tribute, tributes) => {
        if(tribute.health === 0 || tributes.length <= 1){
            return null;
        }

        const myAction = pickAction(tribute, tributes);
        const randOther = pickOtherPlayer(tribute, tributes, myAction.othHealthAff && myAction.othHealthAff < 0);

        const healthAff = myAction.healthAff ? addNoise(myAction.healthAff) : 0;
        const newHealth = clamp(tribute.health + healthAff);
        
        const auraAff = myAction.auraAff ? addNoise(myAction.auraAff) : 0;
        const newAura = tribute.aura + auraAff;

        const newMe = {...tribute, health: newHealth, aura: newAura, nextMove: new Date(Date.now() + addNoise(15000, 5000))}

        const myExtraDamage = extraDamage(tribute.aura);
        const othersDefence = extraDamage(randOther.aura);
        const othHealthAff = myAction.othHealthAff && myAction.othHealthAff < 0 ? Math.min(0, addNoise(myAction.othHealthAff) - myExtraDamage + othersDefence) : myAction.othHealthAff;
        const othersNewHealth = myAction.othHealthAff 
            ? clamp(randOther.health + othHealthAff)
            : randOther.health;

        const othAuraAff = myAction.othAuraAff ? addNoise(myAction.othAuraAff) : 0;
        const othersNewAura = randOther.aura + othAuraAff;

        const newOther = (myAction.othAuraAff || myAction.othHealthAff) 
            ? {...randOther, health: othersNewHealth, aura: othersNewAura} 
            : null;

        const affects = {
            healthAff: healthAff,
            auraAff: auraAff,
            othHealthAff: othHealthAff,
            othAuraAff: othAuraAff,
            actionDesc: myAction.desc,
            myExtraDamage: myAction.othHealthAff < 0 ? myExtraDamage : null,
            othersDefence: myAction.othHealthAff < 0 ? othersDefence : null,
        }

        return {
            updatedTributeData: newMe,
            updatedOtherData: newOther,
            affects: affects,
        }
    }

    let nextMove = new Date()

    for(let i=0; ;i++) {
        await sleep(nextMove - new Date());

        const aliveTributes = await getAliveTributes();
        if(aliveTributes.length <= 1) break;
        nextMove = aliveTributes.sort((t1, t2) => t1.nextMove - t2.nextMove)[0].nextMove;

        const nextTribute = await findAvailableTribute(aliveTributes);
        if (!nextTribute) continue;

        const results = resultOfAction(nextTribute, aliveTributes);
        if(!results) continue;
        const {updatedTributeData, updatedOtherData, affects} = results;
        await updateTribute(updatedTributeData);
        if (updatedOtherData) await updateTribute(updatedOtherData);

        actionLogs.push({log: affects.actionDesc
            .replaceAll("[user]", `<span style="color: ${updatedTributeData.color}">${updatedTributeData.name}</span>`)
            .replaceAll("[other]", updatedOtherData ? `<span style="color: ${updatedOtherData.color}">${updatedOtherData.name}</span>` : "")
            .replaceAll("[weapon]", updatedTributeData.weapon)
            + (updatedTributeData.health === 0 ? `, <span style="color: darkred">causing <span style="color: ${updatedTributeData.color}">${updatedTributeData.name}</span> to die.</span>` : "")
            + (updatedOtherData && updatedOtherData.health === 0 ? `, <span style="color: darkred">killing <span style="color: ${updatedOtherData.color}">${updatedOtherData.name}</span></span>` : "")
        , time: new Date()})
    }

    const winner = (await getAliveTributes())[0]
    actionLogs.push({log: `<span style="color: #6b9b7b">The victor of the hunger games is: <span style="color: ${winner.color}">${winner.name}</span></span>`, time: new Date()});
    gameOver = true;
} 
