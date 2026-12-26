const mongoose = require('mongoose');
const ObjectId = mongoose.Types.ObjectId;
const LeaveAppModel = require('../models/leave-letter-model')
const { successResponse, errorResponse } = require('../helpers/response-helper')
const { findLastNumber } = require('../helpers/id-helper')
const { leaveLetterValidation } = require('../helpers/validation-utils');
const communicationService = require('../services/communication_services');
const StaffModel = require('../models/staff-model');
const { whatsappRecipient } = require('../services/staffContacts')
const { leaveDateTextFormate, findLeaveLetterStatus } = require('../helpers/formate-utils');
const { sendWorkerNotification } = require('../services/notification_service');


const getAllForUser = async (req, res, next) => {
    try {
        const { page, count } = req.query

        const allItems = await LeaveAppModel.find({ staff_id: new ObjectId(req.user.acc_id) }).sort({ reg_date_time: -1 }).skip((page - 1) * count).limit(count)
        const itemCount = await LeaveAppModel.find({ staff_id: new ObjectId(req.user.acc_id) }).count()

        res.status(201).json(successResponse('Get all leave letters', { list: allItems, count: itemCount }))

    } catch (error) {
        next(error)
    }
}

const getAllForAdmin = async (req, res, next) => {
    try {
        const allItems = await LeaveAppModel.aggregate([
            {
                $match: {
                    $nor: [
                        { approved_date_time: { $lte: new Date(new Date().setDate(new Date().getDate() - 5)) } },
                        { rejected_date_time: { $lte: new Date(new Date().setDate(new Date().getDate() - 5)) } },
                        { cancelled_date_time: { $lte: new Date(new Date().setDate(new Date().getDate() - 5)) } }
                    ]
                }
            },
            {
                $lookup: {
                    from: 'staff_datas',
                    localField: 'staff_id',
                    foreignField: '_id',
                    as: 'staff'
                }
            },
            {
                $project: {
                    token_id: 1,
                    leave_status: 1,
                    reg_date_time: 1,
                    leave_type: 1,
                    apply_leave: 1,
                    approved_leave: 1,
                    self_cancel: 1,
                    staff_id: 1,
                    leave_reason: 1,
                    comment: 1,
                    approved_date_time: 1,
                    rejected_date_time: 1,
                    cancelled_date_time: 1,
                    full_name: {
                        $concat: [
                            { $arrayElemAt: ['$staff.first_name', 0] },
                            ' ',
                            { $arrayElemAt: ['$staff.last_name', 0] }
                        ]
                    }
                }
            },
            {
                $sort: {
                    reg_date_time: -1
                }
            }
        ])

        res.status(201).json(successResponse('Get all leave letters', allItems))

    } catch (error) {
        next(error)
    }
}

const totalMonthLeave = async (req, res, next) => {
    try {
        const { staff_id, month } = req.query
        const staffId = staff_id || req.user.acc_id

        if (!month) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        const firstDayOfMonth = month + '-01'
        const lastDayOfMonth = month + '-31'

        const totalCount = await LeaveAppModel.aggregate([
            {
                $match: {
                    staff_id: new ObjectId(staffId),
                    leave_status: 'Approved',
                    approved_days: {
                        $elemMatch: {
                            0: {
                                $gte: firstDayOfMonth,
                                $lte: lastDayOfMonth
                            }
                        }
                    }
                }
            },
            {
                $project: {
                    total_leave: {
                        $sum: {
                            $map: {
                                input: "$approved_days",
                                as: "day",
                                in: {
                                    $cond: {
                                        if: {
                                            $and: [
                                                { $gte: [{ $arrayElemAt: ["$$day", 0] }, firstDayOfMonth] },
                                                { $lte: [{ $arrayElemAt: ["$$day", 0] }, lastDayOfMonth] }
                                            ]
                                        },
                                        then: { $toDouble: { $arrayElemAt: ["$$day", 1] } },
                                        else: 0
                                    }
                                }
                            }
                        }
                    }
                }
            },
            {
                $group: {
                    _id: null,
                    total_leave: { $sum: '$total_leave' }
                }
            }

        ])

        const TotalLeave = totalCount[0]?.total_leave || 0

        res.status(201).json(successResponse('Total This month leave', { total_leave: TotalLeave }))

    } catch (error) {
        next(error)
    }
}


//* V2
const applyLeave = async (req, res, next) => {
    try {
        const { requested_days, reason, comment } = req.body
        const acc_id = req.user.acc_id

        /** Requested_days formate
         * [
         * [date,type,start_time,end_time],
         * [2024-05-25,1,09:30,17:30],
         * [2024-05-26,.5,09:30,13:00],
         * ]
        */

        if (!requested_days[0] || !reason) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        // Validation
        const validation = leaveLetterValidation(requested_days)
        if (validation?.[0] === 'error') {
            return res.status(validation[1]).json(errorResponse(validation[2], validation[1]))
        }

        const tokenIndex = await findLastNumber('l2_token_index')
        const tokenId = 'L2#A' + tokenIndex.toString().padStart(5, '0')

        const insertObj = {
            token_id: tokenId,
            staff_id: acc_id,
            leave_status: 'Pending',
            reg_date_time: new Date(),
            requested_days: requested_days,
            leave_reason: reason,
            comment: comment || undefined
        }

        const leaveApplication = await LeaveAppModel.create(insertObj)

        res.status(201).json(successResponse('Leave applied', leaveApplication))

        // Send Whatsapp Alert
        const staffData = await StaffModel.findOne({ _id: new ObjectId(acc_id) })
        const proAccounts = await StaffModel.find({
            delete: { $ne: true },
            'pro_account.origin': 'ttcr'
        }, 'primary_number secondary_number official_number').lean()

        await communicationService.sendWhatsappBroadcastMessage({
            senderPhoneNumberId: process.env.WA_CLOUD_API_PHONE_NUMBER_ID,
            broadcastNumbers: [...new Set(proAccounts.map(whatsappRecipient).filter(Boolean))].map((phone_number) => ({ phone_number })),
            type: 'template',
            content: {
                template: {
                    name: "leave_requiest_alert_2",
                    language: {
                        code: 'en'
                    },
                    components: [
                        {
                            "type": "body",
                            "parameters": [
                                {
                                    "type": "text",
                                    "text": tokenId
                                },
                                {
                                    "type": "text",
                                    "text": `${staffData?.first_name} ${staffData?.last_name}`
                                },
                                {
                                    "type": "text",
                                    "text": leaveDateTextFormate(requested_days)
                                },
                                {
                                    "type": "text",
                                    "text": `${reason}${comment ? " : " : ""}${comment || ''}`
                                }
                            ]
                        }
                    ]
                }
            }
        })


    } catch (error) {
        next(error)
    }
}

const leaveLetterList = async (req, res, next) => {
    try {

        const { page, limit, status, month } = req.query
        // active : action under 15 days
        const activePeriod = 15
        const count = Number(limit) || 10

        if ((!limit || !page) && status !== 'active' && !month) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        let matchStage = {}
        let additionalStages = []

        // If PAGE
        if (page && limit) {
            additionalStages = [
                {
                    $skip: (page - 1) * count
                },
                {
                    $limit: count
                }
            ]
        }

        // If Status === active
        if (status === 'active') {
            matchStage = {
                $nor: [
                    { action_date_time: { $lte: new Date(new Date().setDate(new Date().getDate() - activePeriod)) } },
                ]
            }
        }

        if (month) {
            const firstDayOfMonth = new Date(month + '01')
            const lastDayOfMonth = new Date(month + '31')

            matchStage = { reg_date_time: { $gte: firstDayOfMonth, $lte: lastDayOfMonth } }
        }



        const TotalCount = await LeaveAppModel.find({ staff_id: new ObjectId(req.user.acc_id) }).count()
        const allItems = await LeaveAppModel.aggregate([
            {
                $match: {
                    staff_id: new ObjectId(req.user.acc_id),
                    ...matchStage
                }
            },
            {
                $lookup: {
                    from: 'staff_datas',
                    localField: 'staff_id',
                    foreignField: '_id',
                    as: 'applyUser'
                }
            },
            {
                $lookup: {
                    from: 'staff_datas',
                    localField: 'action_by',
                    foreignField: '_id',
                    as: 'actionUser'
                }
            },
            {
                $project: {
                    token_id: 1,
                    leave_status: 1,
                    reg_date_time: 1,
                    requested_days: 1,
                    approved_days: 1,
                    self_action: 1,
                    staff_id: 1,
                    leave_reason: 1,
                    comment: 1,
                    action_date_time: 1,
                    full_name: {
                        $concat: [
                            { $arrayElemAt: ['$applyUser.first_name', 0] }, ' ', { $arrayElemAt: ['$applyUser.last_name', 0] }
                        ]
                    },
                    action_by: {
                        $concat: [
                            { $arrayElemAt: ['$actionUser.first_name', 0] }, ' ', { $arrayElemAt: ['$actionUser.last_name', 0] }
                        ]
                    }
                }
            },
            {
                $sort: {
                    reg_date_time: -1
                }
            },
            ...additionalStages
        ])

        res.status(201).json(successResponse('Leave letters', { count: TotalCount, list: allItems }))

    } catch (error) {
        next(error)
    }
}

const leaveLetterListAdmin = async (req, res, next) => {
    try {

        const { page, limit, status, month, staff_id } = req.query
        // active : action under 15 days
        const activePeriod = 15
        const count = Number(limit) || 10

        if ((!limit || !page) && status !== 'active' && !month) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        let matchStage = {}
        let additionalStages = []

        // If PAGE
        if (page && limit) {
            additionalStages = [
                {
                    $skip: (page - 1) * count
                },
                {
                    $limit: count
                }
            ]
        }

        // If Status === active
        if (status === 'active') {
            matchStage = {
                $nor: [
                    { action_date_time: { $lte: new Date(new Date().setDate(new Date().getDate() - activePeriod)) } },
                ]
            }
        }

        if (month) {
            const firstDayOfMonth = new Date(month + '01')
            const lastDayOfMonth = new Date(month + '31')

            matchStage = { reg_date_time: { $gte: firstDayOfMonth, $lte: lastDayOfMonth } }
        }

        if (staff_id) {
            matchStage.staff_id = new ObjectId(staff_id)
        }

        const TotalCount = await LeaveAppModel.find({ staff_id: new ObjectId(req.user.acc_id) }).count()
        const allItems = await LeaveAppModel.aggregate([
            {
                $match: matchStage
            },
            {
                $lookup: {
                    from: 'staff_datas',
                    localField: 'staff_id',
                    foreignField: '_id',
                    as: 'applyUser'
                }
            },
            {
                $lookup: {
                    from: 'staff_datas',
                    localField: 'action_by',
                    foreignField: '_id',
                    as: 'actionUser'
                }
            },
            {
                $project: {
                    token_id: 1,
                    leave_status: 1,
                    reg_date_time: 1,
                    requested_days: 1,
                    approved_days: 1,
                    self_action: 1,
                    staff_id: 1,
                    leave_reason: 1,
                    comment: 1,
                    action_date_time: 1,
                    full_name: {
                        $concat: [
                            { $arrayElemAt: ['$applyUser.first_name', 0] }, ' ', { $arrayElemAt: ['$applyUser.last_name', 0] }
                        ]
                    },
                    action_by: {
                        $concat: [
                            { $arrayElemAt: ['$actionUser.first_name', 0] }, ' ', { $arrayElemAt: ['$actionUser.last_name', 0] }
                        ]
                    }
                }
            },
            {
                $sort: {
                    reg_date_time: -1
                }
            },
            ...additionalStages
        ])

        res.status(201).json(successResponse('Leave letters', { count: TotalCount, list: allItems }))

    } catch (error) {
        next(error)
    }
}

const approveLeaveApplication = async (req, res, next) => {
    try {
        const { _id, days } = req.body

        if (!_id || !days[0]) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        const updateAction = await LeaveAppModel.updateOne({ _id: new ObjectId(_id) }, {
            $set: {
                leave_status: 'Approved',
                approved_days: days,
                action_date_time: new Date(),
                action_by: new ObjectId(req.user.acc_id)
            }
        })

        if (updateAction.modifiedCount < 1) {
            return res.status(404).json(errorResponse('Invalid objectId', 404))
        }

        // Send Whatsapp Alert
        const leaveData = await LeaveAppModel.findOne({ _id: new ObjectId(_id) })
        const staffData = await StaffModel.findOne({ _id: new ObjectId(leaveData?.staff_id) })

        const whatsapp_number = whatsappRecipient(staffData)
        if (whatsapp_number) {

            await communicationService.sendWhatsappMessage({
                senderPhoneNumberId: process.env.WA_CLOUD_API_PHONE_NUMBER_ID,
                to: { phone_number: whatsapp_number },
                type: "template",
                content: {
                    template: {
                        name: "leave_rq_accept_1",
                        language: {
                            code: "en_US"
                        },
                        components: [
                            {
                                "type": "body",
                                "parameters": [
                                    {
                                        "type": "text",
                                        "text": findLeaveLetterStatus(leaveData?.requested_days, days)
                                    },
                                    {
                                        "type": "text",
                                        "text": leaveData?.token_id
                                    },
                                    {
                                        "type": "text",
                                        "text": findLeaveLetterStatus(leaveData?.requested_days, days)
                                    },
                                    {
                                        "type": "text",
                                        "text": leaveDateTextFormate(days)
                                    }
                                ]
                            }
                        ]
                    }
                }
            })
        }

        if (staffData?.uuid) {
            const leaveStatusLabel = findLeaveLetterStatus(leaveData?.requested_days, days);
            const leaveDatesText = leaveDateTextFormate(days);
            setImmediate(() => {
                sendWorkerNotification({
                    workerUuids: [staffData.uuid],
                    notificationId: `leave_approved:${leaveData._id}`,
                    category: 'attendance',
                    subType: 'leave_approved',
                    title: `Leave ${leaveStatusLabel || 'Approved'}`,
                    body: `Your leave request (${leaveData?.token_id || ''}) for ${leaveDatesText} has been approved.`,
                    route: 'leave',
                    targetId: String(leaveData._id),
                    actorType: 'STAFF',
                    actorId: req.user?.worker_uuid || req.user?.acc_id || null,
                    data: { leave_id: String(leaveData._id), token_id: leaveData?.token_id || '', status: 'Approved' },
                });
            });
        }

        res.status(201).json(successResponse('Approved'))

    } catch (error) {
        next(error)
    }
}

const rejectLeaveApplication = async (req, res, next) => {
    try {
        const { _id } = req.body

        if (!_id) {
            return res.status(409).json(errorResponse('Request body is missing', 409))
        }

        const updateAction = await LeaveAppModel.updateOne({ _id: new ObjectId(_id) }, {
            $set: {
                leave_status: 'Rejected',
                action_date_time: new Date(),
                action_by: new ObjectId(req.user.acc_id)
            }
        })

        if (updateAction.modifiedCount < 1) {
            return res.status(404).json(errorResponse('Invalid objectId', 404))
        }

        // Send Whatsapp Alert
        const leaveData = await LeaveAppModel.findOne({ _id: new ObjectId(_id) })
        const staffData = await StaffModel.findOne({ _id: new ObjectId(leaveData?.staff_id) })


        const whatsapp_number = whatsappRecipient(staffData)
        if (whatsapp_number) {

            await communicationService.sendWhatsappMessage({
                senderPhoneNumberId: process.env.WA_CLOUD_API_PHONE_NUMBER_ID,
                to: { phone_number: whatsapp_number },
                type: "template",
                content: {
                    template: {
                        name: "leave_rq_reject_1",
                        language: {
                            code: "en"
                        },
                        components: [
                            {
                                "type": "body",
                                "parameters": [
                                    {
                                        "type": "text",
                                        "text": leaveData?.token_id
                                    }
                                ]
                            }
                        ]
                    }
                }
            })

        }


        if (staffData?.uuid) {
            setImmediate(() => {
                sendWorkerNotification({
                    workerUuids: [staffData.uuid],
                    notificationId: `leave_rejected:${leaveData._id}`,
                    category: 'attendance',
                    subType: 'leave_rejected',
                    title: 'Leave Rejected',
                    body: `Your leave request (${leaveData?.token_id || ''}) has been rejected. Tap to view details.`,
                    route: 'leave',
                    targetId: String(leaveData._id),
                    actorType: 'STAFF',
                    actorId: req.user?.worker_uuid || req.user?.acc_id || null,
                    data: { leave_id: String(leaveData._id), token_id: leaveData?.token_id || '', status: 'Rejected' },
                });
            });
        }

        res.status(201).json(successResponse('Rejected'))

    } catch (error) {
        next(error)
    }
}

const cancelLeaveApplication = async (req, res, next) => {
    try {
        const { _id } = req.query
        const acc_id = req.user.acc_id

        if (!_id) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        const updateAction = await LeaveAppModel.updateOne({ _id: new ObjectId(_id), staff_id: new ObjectId(acc_id) }, {
            $set: {
                leave_status: 'Cancelled',
                action_date_time: new Date(),
                self_action: true,
                action_by: new ObjectId(req.user.acc_id)
            }
        })

        if (updateAction.modifiedCount < 1) {
            return res.status(404).json(errorResponse('Invalid Token Id', 404))
        }

        res.status(201).json(successResponse('Cancelled'))

    } catch (error) {
        next(error)
    }
}

const cancelLeaveApplicationAdmin = async (req, res, next) => {
    try {
        const { _id } = req.query

        if (!_id) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        const updateAction = await LeaveAppModel.updateOne({ _id: new ObjectId(_id) }, {
            $set: {
                leave_status: 'Cancelled',
                action_date_time: new Date(),
                action_by: new ObjectId(req.user.acc_id)
            }
        })

        if (updateAction.modifiedCount < 1) {
            return res.status(404).json(errorResponse('Invalid token Id', 404))
        }

        res.status(201).json(successResponse('Cancelled'))

    } catch (error) {
        next(error)
    }
}

const dailyLeaveReport = async (req, res, next) => {
    try {
        const { from_date, to_date, tracker } = req.query

        if (!from_date || !to_date) {
            return res.status(409).json(errorResponse('Request query is missing', 409))
        }

        // Group And Project
        let groupStage = {}, projectStage = {}

        if (!tracker) {
            groupStage = {
                token_id: '$token_id',
                leave_oid: '$leave_oid',
                approved_day: '$approved_day',
                leave_type: '$leave_type',
                leave_from_time: '$leave_from_time',
                leave_end_time: '$leave_end_time',
                leave_reason: '$leave_reason',
                leave_status: '$leave_status',
                full_name: '$full_name',
                staff_id: '$staff_id'
            }

            projectStage = {
                token_id: 1,
                leave_oid: '$_id',
                approved_day: { $arrayElemAt: ['$approved_days', 0] },
                leave_type: { $arrayElemAt: ['$approved_days', 1] },
                leave_from_time: { $arrayElemAt: ['$approved_days', 2] },
                leave_end_time: { $arrayElemAt: ['$approved_days', 3] },
                leave_reason: 1,
                leave_status: 1,
                full_name: {
                    $concat: [
                        { $arrayElemAt: ['$staffData.first_name', 0] },
                        ' ',
                        { $arrayElemAt: ['$staffData.last_name', 0] }
                    ]
                },
                staff_id: 1,
            }
        }

        const leaveReport = await LeaveAppModel.aggregate([
            {
                $match: {
                    leave_status: 'Approved',
                    approved_days: {
                        $elemMatch: {
                            0: {
                                $gte: from_date,
                                $lte: to_date
                            }
                        }
                    }
                }
            },
            {
                $unwind: '$approved_days'
            },
            {
                $lookup: {
                    from: 'staff_datas',
                    localField: 'staff_id',
                    foreignField: '_id',
                    as: 'staffData'
                }
            },
            {
                $project: {
                    token_id: 1,
                    leave_oid: '$_id',
                    leave_type: { $arrayElemAt: ['$approved_days', 1] },
                    staff_id: 1,
                    approved_day: { $arrayElemAt: ['$approved_days', 0] },
                    ...projectStage
                }
            },
            {
                $group: {
                    _id: {
                        approved_day: '$approved_day',
                    },
                    staff_list: {
                        $push: {
                            token_id: '$token_id',
                            leave_oid: '$leave_oid',
                            leave_type: '$leave_type',
                            staff_id: '$staff_id',
                            ...groupStage
                        }
                    }
                }
            },
            {
                $project: {
                    date: '$_id.approved_day',
                    staff_list: '$staff_list',
                    count: { $size: '$staff_list' },
                    _id: 0
                }
            },
            {
                $sort: {
                    date: 1
                }
            }
        ])

        const transformedData = leaveReport.reduce((acc, current) => {
            const dateKey = current.date;
            acc[dateKey] = current.staff_list;
            return acc;
        }, {});

        res.status(201).json(successResponse('Daily leave report', transformedData, 201))

    } catch (error) {
        next(error)
    }
}


const getSingleLeaveForUser = async (req, res, next) => {
    try {
        const leaveId = req.params.id;
        if (!ObjectId.isValid(leaveId)) {
            return res.status(400).json(errorResponse('Invalid leave id', 400));
        }
        const rows = await LeaveAppModel.aggregate([
            {
                $match: {
                    _id: new ObjectId(leaveId),
                    staff_id: new ObjectId(req.user.acc_id),
                }
            },
            {
                $lookup: {
                    from: 'staff_datas',
                    localField: 'action_by',
                    foreignField: '_id',
                    as: 'action_by_info'
                }
            },
            {
                $project: {
                    token_id: 1,
                    leave_status: 1,
                    reg_date_time: 1,
                    requested_days: 1,
                    approved_days: 1,
                    leave_reason: 1,
                    comment: 1,
                    action_date_time: 1,
                    self_action: 1,
                    action_by: {
                        $concat: [
                            { $ifNull: [{ $arrayElemAt: ['$action_by_info.first_name', 0] }, ''] },
                            ' ',
                            { $ifNull: [{ $arrayElemAt: ['$action_by_info.last_name', 0] }, ''] }
                        ]
                    }
                }
            }
        ]);
        if (!rows.length) {
            return res.status(404).json(errorResponse('Leave request not found', 404));
        }
        return res.status(200).json(successResponse('Leave letter details', rows[0], 200));
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    applyLeave, getAllForUser, getSingleLeaveForUser, cancelLeaveApplication, getAllForAdmin, totalMonthLeave,
    approveLeaveApplication, rejectLeaveApplication, leaveLetterList, leaveLetterListAdmin,
    cancelLeaveApplicationAdmin, dailyLeaveReport
}
