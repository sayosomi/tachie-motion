-- Exercise selection of a folded child timeline without running Resolve.
local movie = {GetClipProperty=function() return "/demo/0001_01_actor.mov" end}
local function track(item)
    return {
        GetTrackCount=function() return 1 end,
        GetItemListInTrack=function() return {item} end,
    }
end
local inner = track({GetMediaPoolItem=function() return movie end})
local child = track({GetCompoundClip=function() return inner end})
local nested = {
    GetClipProperty=function() return "" end,
    GetTimeline=function() return child end,
}
local timeline = {GetSelectedClips=function()
    return {{GetMediaPoolItem=function() return nested end}}
end}
local edits, relinks = 0, 0
local pool = {
    ExportMetadata=function(_, path, clips)
        assert(path == "/inbox/edit.csv" and clips[1] == movie)
        edits = edits + 1
        return true
    end,
    GetRootFolder=function() return {
        GetClipList=function() return {movie} end,
        GetSubFolderList=function() return {} end,
    } end,
    RelinkClips=function(_, clips, path)
        assert(path == "/demo" and clips[1] == movie)
        relinks = relinks + 1
        return true
    end,
}
local project = {
    GetMediaPool=function() return pool end,
    GetCurrentTimeline=function() return timeline end,
}
resolve = {GetProjectManager=function()
    return {GetCurrentProject=function() return project end}
end}
local menu = assert(loadfile("scripts/resolve_menu.lua"))
menu("/inbox", "edit")
menu("/inbox", "relink")
assert(edits == 1 and relinks == 1)
