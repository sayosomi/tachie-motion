-- Installed with the private CSV destination and action filled in by the installer.
local inbox, action = ...
local project = resolve:GetProjectManager():GetCurrentProject()
local pool = project and project:GetMediaPool()
local timeline = project and project:GetCurrentTimeline()
if not timeline then print("タイムラインを開いてください。") return end

local function visit(video, consume, insideCompound)
    for n = 1, video:GetTrackCount("video") do
        for _, item in ipairs(video:GetItemListInTrack("video", n) or {}) do
            local child = not insideCompound and item:GetCompoundClip()
            if child then visit(child, consume, true)
            else consume(item:GetMediaPoolItem()) end
        end
    end
end

local function folder(clip)
    local path = clip and clip:GetClipProperty("File Path")
    if type(path) ~= "string" then return end
    -- The generated names start with a speech index or a wait index.
    local dir, name = path:match("^(/.*)/([^/]+%.mov)$")
    if name and (name:match("^%d+_%d+_") or name:match("^wait_%d+_%d+")) then return dir end
end

-- INCLUDE resolve_fold.lua

local first, directory, ambiguous
local function include(clip)
    local parent = folder(clip)
    if not parent then return end
    if directory and directory ~= parent then ambiguous = true end
    first, directory = first or clip, parent
end

local selected = timeline:GetSelectedClips() or {}
if #selected == 0 then
    visit(timeline, include)
else
    for _, item in ipairs(selected) do
        local clip = item:GetMediaPoolItem()
        if folder(clip) then
            include(clip)
        elseif clip then
            local child = clip:GetTimeline() or clip:GetCompoundClip()
            if child then visit(child, include) end
        end
    end
end
if not first or ambiguous then
    print("1作品の連携MOVか、そのタイムラインを選択してください。")
    return
end

if action == "relink" then
    local clips = {}
    local function collect(bin)
        for _, clip in ipairs(bin:GetClipList() or {}) do
            if folder(clip) == directory then clips[#clips+1] = clip end
        end
        for _, child in ipairs(bin:GetSubFolderList() or {}) do collect(child) end
    end
    collect(pool:GetRootFolder())
    if #clips > 0 and pool:RelinkClips(clips, directory) then
        print("tachie-motion: 再リンク " .. #clips .. " 件")
    else
        print("再リンクできません。メディアプールで素材の場所を確認してください。")
    end
else
    -- Export one source reference. Never export an entire bin or timeline.
    if not pool:ExportMetadata(inbox .. "/" .. action .. ".csv", {first}) then
        print("素材のCSVを出力できません。連携メニューを再インストールしてください。")
    end
end
