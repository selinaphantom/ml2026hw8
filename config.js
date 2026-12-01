/**
 * 字體資料來源設定
 * 網站與 font_dataset 放在同一個 GitHub Repository 時，owner / repo 會自動判斷。
 * 若使用自訂網域或本機測試，可自行填入 owner / repo。
 */
window.FONT_DATA_CONFIG = {
    owner: "",             // 選填：GitHub 使用者名稱；留空時自動判斷
    repo: "",              // 選填：Repository 名稱；留空時自動判斷
    branch: "main",        // 你的資料所在分支
    datasetPath: "font_dataset",
    neatFolder: "工整",
    roughFolder: "潦草",
    itemsPerCategory: 50   // 每個種類隨機顯示幾個字
};
